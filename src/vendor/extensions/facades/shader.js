// GLSL for facades, patched into a three.js MeshStandardMaterial (onBeforeCompile). One program draws walls, window
// grids with parallax interiors, shop fronts, roll-up doors, copings, awnings and roofs from the per-instance numbers in
// params.js. Tier changes are uniforms only (no relink); see runtime.js for the uniform set.
//
// Fragment order in three r170 (meshphysical): color -> roughness -> metalness -> normal_fragment_maps -> emissive ->
// lights -> aomap. The facade writes its albedo after color_fragment, its roughness and metalness after theirs, its
// normal after normal_fragment_maps (the include text stays, so later hooks such as weather/three-wet.js still find it),
// its emissive (interiors, reflections, signs) after emissivemap_fragment, and its occlusion after aomap_fragment.
import { KIND_CARDS, LAYERS, ROOM_KINDS } from './materials.js';

export const SHADER_VERSION = 'facade-1';

const VERTEX_HEAD = /* glsl */`
attribute vec4 facadeA;
attribute vec4 facadeB;
attribute vec4 facadeC;
attribute vec4 facadeD;
varying vec3 vFcLocal;
varying vec3 vFcWorld;
varying vec3 vFcNormalL;
varying vec3 vFcNormalW;
varying vec3 vFcRightW;
flat varying vec3 vFcSize;
flat varying vec4 vFcA;
flat varying vec4 vFcB;
flat varying vec4 vFcC;
flat varying vec4 vFcD;
`;

const VERTEX_BODY = /* glsl */`
{
  #ifdef USE_INSTANCING
    mat4 fcM = modelMatrix * instanceMatrix;
  #else
    mat4 fcM = modelMatrix;
  #endif
  vec3 fcScale = vec3( length( fcM[ 0 ].xyz ), length( fcM[ 1 ].xyz ), length( fcM[ 2 ].xyz ) );
  vFcSize = fcScale;
  vFcLocal = position * fcScale;
  vFcWorld = ( fcM * vec4( position, 1.0 ) ).xyz;
  vFcNormalL = normal;
  vec3 fcR = abs( normal.y ) > 0.99 ? vec3( 1.0, 0.0, 0.0 ) : normalize( vec3( normal.z, 0.0, - normal.x ) );
  vFcNormalW = normalize( mat3( fcM ) * normal );
  vFcRightW = normalize( mat3( fcM ) * fcR );
  vFcA = facadeA;
  vFcB = facadeB;
  vFcC = facadeC;
  vFcD = facadeD;
}
`;

const FRAGMENT_HEAD = /* glsl */`
#define FC_LAYERS ${LAYERS.length}
#define FC_KINDS ${ROOM_KINDS.length}
#define FC_TRIM ${LAYERS.indexOf('trim')}
#define FC_MEMBRANE ${LAYERS.indexOf('membrane')}
uniform highp sampler2DArray fcAlbedo;
uniform highp sampler2DArray fcNormal;
uniform highp sampler2DArray fcRooms;
uniform vec4 fcLayer[ FC_LAYERS ];
uniform vec3 fcMean[ FC_LAYERS ];
uniform vec2 fcKind[ FC_KINDS ];
uniform vec4 fcTier;
uniform vec4 fcLight;
uniform vec4 fcCard;
uniform vec3 fcZenith;
uniform vec3 fcHorizon;
uniform vec3 fcGround;
varying vec3 vFcLocal;
varying vec3 vFcWorld;
varying vec3 vFcNormalL;
varying vec3 vFcNormalW;
varying vec3 vFcRightW;
flat varying vec3 vFcSize;
flat varying vec4 vFcA;
flat varying vec4 vFcB;
flat varying vec4 vFcC;
flat varying vec4 vFcD;

float fcOn = 0.0;
vec3 fcAlb = vec3( 0.0 );
float fcRough = 0.9;
float fcMetal = 0.0;
vec3 fcNw = vec3( 0.0, 1.0, 0.0 );
vec3 fcEmit = vec3( 0.0 );
float fcAO = 1.0;

float fcHash( vec3 p ) {
  p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
  p += dot( p, p.yzx + 33.33 );
  return fract( ( p.x + p.y ) * p.z );
}
float fcNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = fcHash( vec3( i, 1.7 ) ), b = fcHash( vec3( i + vec2( 1.0, 0.0 ), 1.7 ) );
  float c = fcHash( vec3( i + vec2( 0.0, 1.0 ), 1.7 ) ), d = fcHash( vec3( i + vec2( 1.0, 1.0 ), 1.7 ) );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}
// Anti-aliased box: 1 inside [lo, hi], 0 outside, a one-pixel ramp at the edges.
float fcBox( vec2 p, vec2 lo, vec2 hi, vec2 fw ) {
  vec2 a = clamp( ( p - lo ) / fw + 0.5, 0.0, 1.0 );
  vec2 b = clamp( ( hi - p ) / fw + 0.5, 0.0, 1.0 );
  return a.x * a.y * b.x * b.y;
}
vec3 fcLayerAlbedo( int i, vec2 uv, vec3 tint ) {
  vec3 tex = texture( fcAlbedo, vec3( uv, float( i ) ) ).rgb;
  vec3 tinted = tex / max( fcMean[ i ], vec3( 0.02 ) ) * tint;
  return mix( tex, tinted, fcLayer[ i ].y );
}
// Tangent-space normal and roughness of a layer.
vec3 fcLayerNormal( int i, vec2 uv, inout float rough ) {
  vec3 t = texture( fcNormal, vec3( uv, float( i ) ) ).rgb;
  rough = t.z;
  vec2 n = ( t.xy * 2.0 - 1.0 ) * fcLayer[ i ].z * fcTier.y;
  return normalize( vec3( n, 1.0 ) );
}
float fcBand( float x, float lo, float hi, float w ) {
  return clamp( ( x - lo ) / w + 0.5, 0.0, 1.0 ) * clamp( ( hi - x ) / w + 0.5, 0.0, 1.0 );
}
// A row of the trim sheet: u in metres along the trim, t in 0..1 across the row (0 = bottom), rows in eighths from the top.
vec2 fcTrimUV( float u, float t, float first, float last ) {
  float lo = 1.0 - last / 8.0, hi = 1.0 - first / 8.0;
  return vec2( u, mix( lo + 0.004, hi - 0.004, clamp( t, 0.0, 1.0 ) ) );
}

// What a viewer sees through one window: the room card (parallax interior on MEDIUM/HIGH, a flat picture on LOW and
// MINIMAL), blinds or curtains, the night light, and the sky reflected by the glass.
//   p: metres across the room front (0..room.x, 0..room.y), room: width, height, depth; cell: a per-window id
void fcGlass( vec2 p, vec3 room, float kind, vec3 cell, vec2 glassUV, vec3 Vt, vec3 Vw, vec3 Nw, vec3 Rw, vec3 Bw,
              float far, float tinted, inout vec3 alb, inout vec3 emit, inout float rough ) {
  float h1 = fcHash( cell ), h2 = fcHash( cell + 3.7 ), h3 = fcHash( cell + 11.3 );
  float night = fcLight.x;
  vec3 interior = vec3( 0.0 );
  float litProb = clamp( vFcC.w * ( 0.45 + 1.1 * fcHash( vec3( cell.y, vFcA.z * 91.0, 4.1 ) ) ), 0.0, 1.0 );
  float lit = mix( step( h2, litProb ), litProb, smoothstep( 0.3, 1.0, far ) );
  vec3 lamp = mix( vec3( 1.0, 0.78, 0.55 ), vec3( 0.86, 0.93, 1.0 ), min( 1.0, step( 0.62, h3 ) * step( 1.5, kind ) * step( kind, 2.5 ) + step( 0.85, h3 ) ) );
  float level = mix( fcLight.y, mix( 0.025, fcLight.z, lit ), night );
  if ( kind > 0.5 ) {
    vec2 card = fcKind[ int( kind - 0.5 ) ];
    float layer = card.x + min( floor( h1 * card.y ), card.y - 1.0 );
    vec3 p0 = vec3( clamp( p / room.xy, 0.001, 0.999 ), 0.0 );
    vec3 v = Vt;
    if ( h3 > 0.5 ) { p0.x = 1.0 - p0.x; v.x = - v.x; }
    vec2 uv;
    float lod = log2( max( max( fwidth( p0.x ), fwidth( p0.y ) ) * fcCard.x * 0.6, 1.0 ) );
    if ( fcTier.x > 0.5 && far < 0.6 ) {
      vec3 d = vec3( - v.x / room.x, - v.y / room.y, max( v.z, 0.02 ) / room.z );
      d = sign( d ) * max( abs( d ), vec3( 1e-5 ) );
      vec3 t3 = ( step( 0.0, d ) - p0 ) / d;
      float t = min( min( t3.x, t3.y ), t3.z );
      vec3 hit = clamp( p0 + d * t, 0.0, 1.0 );
      uv = 0.5 + ( hit.xy - 0.5 ) / ( 1.0 + hit.z );
    } else {
      uv = p0.xy;
    }
    interior = textureLod( fcRooms, vec3( uv, layer ), lod ).rgb * level * lamp;
    // Blinds (pulled down from the top) or curtains (drawn in from the sides), just behind the glass.
    float slat = mix( 0.78 + 0.22 * smoothstep( 0.25, 0.75, fract( p.y / 0.04 ) ), 0.9, clamp( fwidth( p.y ) / 0.03, 0.0, 1.0 ) );
    // About one window in five has its blinds part way down, one in seven its curtains part drawn.
    float blinds = step( h3, 0.2 ) * step( 1.0 - ( 0.15 + 0.7 * fract( h3 * 7.31 ) ), glassUV.y );
    float side = 0.08 + 0.24 * fract( h3 * 13.7 );
    float curtain = step( 0.2, h3 ) * step( h3, 0.34 ) * max( step( glassUV.x, side ), step( 1.0 - side * 0.85, glassUV.x ) );
    vec3 fabric = mix( vec3( 0.78, 0.72, 0.62 ), mix( vec3( 0.45, 0.5, 0.58 ), vec3( 0.55, 0.32, 0.25 ), step( 0.5, fract( h3 * 5.1 ) ) ),
                       step( 0.4, fract( h3 * 3.3 ) ) );
    float folds = 0.82 + 0.18 * sin( glassUV.x * 60.0 + h3 * 9.0 );
    float shade = max( blinds, curtain );
    vec3 cover = blinds > 0.5 ? vec3( 0.74, 0.72, 0.67 ) * slat : fabric * folds;
    // A blind or curtain is lit from behind the glass: dimmer than a sunlit wall by day, a soft glow at night.
    float coverLight = mix( fcLight.y * 0.95, mix( 0.02, fcLight.z * 0.32, lit ), night );
    interior = mix( interior, cover * coverLight * lamp, shade * ( 1.0 - 0.5 * far ) );
  }
  // Each pane sits a hair off true, so neighbouring panes reflect slightly different skies.
  vec3 n = normalize( Nw + ( Rw * ( h1 - 0.5 ) + Bw * ( h2 - 0.5 ) ) * 0.025 );
  vec3 r = reflect( - Vw, n );
  float cosT = clamp( dot( n, Vw ), 0.0, 1.0 );
  float f0 = mix( 0.045, 0.09, tinted );
  float fres = f0 + ( 1.0 - f0 ) * pow( 1.0 - cosT, 5.0 );
  vec3 env = r.y >= 0.0 ? mix( fcHorizon, fcZenith, pow( r.y, 0.55 ) ) : mix( fcHorizon * 0.6, fcGround, clamp( - r.y * 4.0, 0.0, 1.0 ) );
  // Buildings across the street in the reflection: a ragged skyline band above the horizon.
  float az = atan( r.z, r.x ) * 9.0 + vFcA.z * 37.0;
  float skyline = 0.04 + 0.22 * fcHash( vec3( floor( az ), 2.0, 5.0 ) );
  env = mix( env, fcGround * 1.35 + fcHorizon * 0.12, step( r.y, skyline ) * 0.75 * step( 0.0, r.y ) );
  env *= mix( vec3( 1.0 ), vec3( 0.75, 0.9, 0.95 ), tinted );
  interior *= mix( vec3( 1.0 ), vec3( 0.42, 0.52, 0.52 ), tinted );
  emit += interior * ( 1.0 - fres ) + env * fres * fcLight.w;
  alb = vec3( 0.015, 0.017, 0.018 );
  rough = 0.06;
}

void fcFacade( vec3 tint ) {
  int layer = int( vFcA.x - 0.5 );
  int scheme = int( vFcA.y + 0.5 );
  float seed = vFcA.z;
  int flags = int( vFcA.w + 0.5 );
  float wear = vFcD.z * fcTier.z;
  vec3 nL = normalize( vFcNormalL );
  vec3 Nw = normalize( vFcNormalW );
  vec3 Rw = normalize( vFcRightW - Nw * dot( vFcRightW, Nw ) );
  vec3 Bw = cross( Nw, Rw );
  vec3 Vw = normalize( cameraPosition - vFcWorld );
  vec3 Vt = vec3( dot( Vw, Rw ), dot( Vw, Bw ), dot( Vw, Nw ) );
  bool vertical = abs( nL.y ) < 0.5;
  vec3 rL = abs( nL.y ) > 0.99 ? vec3( 1.0, 0.0, 0.0 ) : normalize( vec3( nL.z, 0.0, - nL.x ) );
  vec3 bL = cross( nL, rL );
  float L = dot( abs( rL ), vFcSize ), H = dot( abs( bL ), vFcSize );
  vec2 f = vec2( dot( vFcLocal, rL ) + 0.5 * L, dot( vFcLocal, bL ) + 0.5 * H );
  bool world = ( flags & 32 ) != 0 || ( !vertical && scheme != 6 && scheme != 7 && scheme != 5 );
  vec2 fm = world ? vec2( dot( vFcWorld, Rw ), dot( vFcWorld, Bw ) ) : f;
  vec2 fw = max( fwidth( fm ), vec2( 1e-4 ) );

  // Base material: the wall layer (the roof layer on top faces). A membrane roof does not take the wall colour: each
  // building gets its own sheet, from white TPO through weathered grey to the odd dark bitumen deck.
  int base = layer;
  bool roofTop = nL.y > 0.7 && vFcD.y > 0.5 && scheme != 5 && scheme != 7;
  if ( roofTop ) base = int( vFcD.y - 0.5 );
  vec3 baseTint = tint;
  if ( roofTop && base == FC_MEMBRANE ) {
    float rv = fcHash( vec3( seed * 31.7, 4.1, 1.3 ) );
    baseTint = rv < 0.12 ? vec3( 0.2, 0.2, 0.21 ) : mix( vec3( 0.5, 0.5, 0.49 ), vec3( 0.8, 0.8, 0.78 ), ( rv - 0.12 ) / 0.88 );
  }
  vec2 uv = fm * fcLayer[ base ].x + vec2( seed * 7.31, seed * 3.17 );
  vec3 alb = fcLayerAlbedo( base, uv, baseTint );
  float rough = 0.85;
  vec3 nT = vec3( 0.0, 0.0, 1.0 );
  if ( fcTier.y > 0.0 ) nT = fcLayerNormal( base, uv, rough );
  else rough = texture( fcNormal, vec3( uv, float( base ) ) ).b;
  float metal = fcLayer[ base ].w;
  vec3 emit = vec3( 0.0 );
  float ao = 1.0;

  // Weathering: large-scale blotches, rain splash at the foot of a wall, streaks run down from the parapet.
  float macro = fcNoise( vFcWorld.xz * 0.09 + vec2( vFcWorld.y * 0.05, seed * 13.0 ) );
  alb *= 1.0 + ( macro - 0.5 ) * 0.2 * wear;
  if ( vertical ) {
    float splash = 1.0 - smoothstep( 0.0, 1.3, f.y );
    alb *= 1.0 - 0.26 * wear * splash * ( 0.55 + 0.45 * fcNoise( vec2( fm.x * 1.3, 0.5 ) ) );
    // Irregular columns of grime, each its own length, fading as they run down the wall.
    float run = 1.5 + 8.0 * fcNoise( vec2( fm.x * 0.45 + seed * 7.0, 4.0 ) );
    float column = smoothstep( 0.42, 0.72, fcNoise( vec2( fm.x * 1.7 + seed * 11.0, seed * 5.0 ) ) );
    column *= 0.55 + 0.45 * fcNoise( vec2( fm.x * 6.1 + seed * 3.0, f.y * 0.35 ) );
    alb *= 1.0 - 0.3 * wear * column * ( 1.0 - smoothstep( 0.0, run, H - f.y ) );
  }

  int bit = nL.x > 0.5 ? 1 : nL.x < - 0.5 ? 2 : nL.z > 0.5 ? 4 : nL.z < - 0.5 ? 8 : 0;
  bool street = ( flags & bit ) != 0;
  vec3 trimTint = mix( tint, vec3( 0.86, 0.85, 0.82 ), vFcD.w );

  float rim = 0.0;
  if ( scheme == 6 ) {
    // Coping or cornice: the trim sheet's cornice profile across the band. On top, a cap that carries a roof layer is
    // the roof itself inside a 0.3 m coping rim of the cap's own material; without one the whole top is coping.
    if ( vertical ) {
      vec2 tuv = fcTrimUV( fm.x, f.y / max( H, 0.01 ), 0.0, 1.0 );
      alb = texture( fcAlbedo, vec3( tuv, float( FC_TRIM ) ) ).rgb * trimTint * 1.1;
      if ( fcTier.y > 0.0 ) nT = fcLayerNormal( FC_TRIM, tuv, rough );
      rough = 0.75;
      metal = 0.0;
    } else if ( roofTop ) {
      float edge = min( min( f.x, L - f.x ), min( f.y, H - f.y ) );
      rim = 1.0 - clamp( ( edge - 0.3 ) / max( fw.x, 1e-4 ) + 0.5, 0.0, 1.0 );
      if ( rim > 0.0 ) {
        vec2 cuv = fm * fcLayer[ layer ].x;
        alb = mix( alb, fcLayerAlbedo( layer, cuv, trimTint ) * 0.92, rim );
        metal = mix( metal, fcLayer[ layer ].w, rim );
        rough = mix( rough, 0.8, rim );
      }
    }
  } else if ( scheme == 7 ) {
    // Awning: canvas from the trim sheet, striped if flagged, darker underneath.
    vec2 tuv = fcTrimUV( fm.x, fract( fm.y ), 6.0, 7.0 );
    float stripe = ( flags & 128 ) != 0 ? step( 0.5, fract( fm.x / 0.55 ) ) : 0.0;
    alb = texture( fcAlbedo, vec3( tuv, float( FC_TRIM ) ) ).rgb * mix( tint, vec3( 0.9, 0.88, 0.82 ), stripe );
    if ( fcTier.y > 0.0 ) nT = fcLayerNormal( FC_TRIM, tuv, rough );
    rough = 0.85;
    metal = 0.0;
    if ( nL.y < - 0.5 ) alb *= 0.55;
  } else if ( scheme == 5 ) {
    // Pane: the face across the box's thinnest side is glass, the edges are frame.
    vec3 s = vFcSize;
    vec3 thin = s.x < s.y && s.x < s.z ? vec3( 1.0, 0.0, 0.0 ) : s.y < s.z ? vec3( 0.0, 1.0, 0.0 ) : vec3( 0.0, 0.0, 1.0 );
    if ( abs( dot( nL, thin ) ) > 0.5 ) {
      vec3 room = vec3( vFcB.x, vFcB.y, vFcB.w );
      vec2 p = vec2( f.x + 0.5 * ( room.x - L ), f.y + vFcB.z );
      // A pane wider than one room (a ribbon or curtain run) looks into a row of rooms, one per bay.
      float ri = 0.0;
      vec2 gUV = f / vec2( L, H );
      if ( L > room.x * 1.5 ) {
        float rw = L / floor( L / room.x + 0.5 );
        ri = floor( f.x / rw );
        p.x = f.x - ri * rw;
        room.x = rw;
        gUV.x = p.x / rw;
      }
      float far = smoothstep( 0.15, 0.6, fw.x / max( room.x, 0.1 ) );
      float frame = 1.0 - fcBox( f, vec2( 0.035 ), vec2( L, H ) - 0.035, fw );
      vec3 gAlb = alb, gEmit = vec3( 0.0 );
      float gRough = rough;
      fcGlass( p, room, vFcD.x, vec3( floor( vFcWorld.xz * 0.5 ) + ri * 7.0, seed * 17.0 + floor( vFcWorld.y / 3.0 ) ), gUV, Vt, Vw, Nw, Rw, Bw,
               far, 0.0, gAlb, gEmit, gRough );
      vec3 frameCol = ( flags & 64 ) != 0 ? vec3( 0.42, 0.44, 0.45 ) : vec3( 0.88, 0.87, 0.84 );
      alb = mix( gAlb, frameCol, frame );
      emit = gEmit * ( 1.0 - frame );
      rough = mix( gRough, 0.45, frame );
      metal = mix( 0.0, ( flags & 64 ) != 0 ? 0.6 : 0.0, frame );
      nT = vec3( 0.0, 0.0, 1.0 );
    }
  } else if ( vertical && scheme >= 1 && scheme <= 4 && !world ) {
    // Window grid: whole bays across the wall, whole storeys above the ground floor, a parapet on top.
    float edge = min( 0.6, L * 0.08 );
    float nb = max( 1.0, floor( ( L - 2.0 * edge ) / vFcB.x + 0.5 ) );
    float bw = ( L - 2.0 * edge ) / nb;
    float gnd = min( vFcB.z, H );
    float top = H - vFcB.w;
    float ns = max( 0.0, floor( ( top - gnd ) / vFcB.y + 0.5 ) );
    float sh = ns > 0.0 ? ( top - gnd ) / ns : vFcB.y;
    float bi = clamp( floor( ( f.x - edge ) / bw ), 0.0, nb - 1.0 );
    float lx = f.x - edge - ( bi + 0.5 ) * bw;
    float far = smoothstep( 0.12, 0.5, fw.x / bw );
    bool inside = f.x > edge && f.x < L - edge;
    bool ground = f.y < gnd;
    bool retail = ground && street && ( flags & 16 ) != 0;
    float si = ground ? - 1.0 : floor( ( f.y - gnd ) / sh );
    float ly = ground ? f.y : f.y - gnd - si * sh;
    float rh = ground ? gnd : sh;
    float hw = 0.0, y0 = 0.0, y1 = 0.0, recess = 0.14, frameW = 0.06;
    float roomKind = vFcD.x, roomDepth = 5.0, tinted = 0.0;
    bool glass = true, door = false, sill = scheme == 1;
    if ( ground && scheme == 4 ) {
      // Industrial: roll-up doors on the street faces, every other bay; blank elsewhere.
      glass = false;
      if ( street && mod( bi + floor( seed * 4.0 ), 2.0 ) < 0.5 ) { hw = min( 1.9, bw * 0.42 ); y0 = 0.0; y1 = min( 4.3, gnd - 0.4 ); door = true; recess = 0.1; }
    } else if ( retail ) {
      hw = 0.5 * bw - 0.1; y0 = 0.45; y1 = gnd - 1.05; recess = 0.08; frameW = 0.07; roomKind = 4.0; roomDepth = 7.5; sill = false;
      if ( bi == floor( seed * nb ) ) y0 = 0.04;
    } else if ( ground ) {
      bool tall = gnd > vFcB.y * 1.25;
      hw = 0.5 * min( vFcC.x * ( tall ? 1.3 : 1.0 ), bw - 0.6 );
      y0 = tall ? 0.6 : vFcC.y; y1 = tall ? gnd - 0.7 : min( vFcC.z, gnd - 0.3 );
      if ( tall && vFcD.x > 0.5 ) roomKind = 6.0;
      if ( scheme >= 2 ) { hw = 0.5 * bw - 0.05; sill = false; }
    } else if ( f.y < top ) {
      if ( scheme == 1 ) { hw = 0.5 * min( vFcC.x, bw - 0.6 ); y0 = vFcC.y; y1 = min( vFcC.z, sh - 0.3 ); }
      else if ( scheme == 2 ) { hw = 0.5 * bw + 0.02; y0 = vFcC.y; y1 = min( vFcC.z, sh - 0.25 ); recess = 0.05; frameW = 0.045; }
      else if ( scheme == 3 ) { hw = 0.5 * bw + 0.02; y0 = 0.0; y1 = sh; recess = 0.02; frameW = 0.035; tinted = 1.0; roomDepth = 6.0; }
      else if ( si > ns - 1.5 ) { hw = 0.5 * bw - 0.3; y0 = sh - 1.3; y1 = sh - 0.45; glass = true; roomKind = 5.0; }
    }
    float coverage = clamp( 2.0 * hw / bw, 0.0, 1.0 ) * clamp( ( y1 - y0 ) / rh, 0.0, 1.0 );
    if ( street && ( flags & 256 ) != 0 ) hw = 0.0;
    if ( hw > 0.0 && inside ) {
      vec2 q = vec2( lx, ly );
      float open = fcBox( q, vec2( - hw, y0 ), vec2( hw, y1 ), fw );
      vec2 off = - Vt.xy / max( Vt.z, 0.08 ) * recess;
      vec2 g = q + off;
      float onPlane = fcBox( g, vec2( - hw, y0 ), vec2( hw, y1 ), fw );
      float pane = fcBox( g, vec2( - hw + frameW, y0 + frameW ), vec2( hw - frameW, y1 - frameW ), fw );
      // Mullions: one down the middle of wide openings, a transom in shop fronts and curtain walls.
      float mull = 1.0;
      if ( retail ) mull *= 1.0 - fcBand( g.y, y1 - 0.75, y1 - 0.68, fw.y );
      if ( scheme == 3 && !ground ) mull *= 1.0 - fcBand( g.y, 0.9, 0.96, fw.y );
      if ( 2.0 * hw > 2.2 && !door && scheme != 3 ) mull *= 1.0 - fcBand( g.x, - 0.03, 0.03, fw.x );
      if ( scheme == 3 && !ground && g.y < 0.93 ) roomKind = 0.0;
      pane *= mull;
      float frame = onPlane - pane;
      float reveal = open * ( 1.0 - onPlane );
      // Far away the grid becomes its average, so it never shimmers: same colour, no pattern finer than a pixel.
      pane = mix( pane, coverage * 0.88, far );
      frame = mix( frame, coverage * 0.12, far );
      reveal *= 1.0 - far;
      vec3 frameCol = ( flags & 64 ) != 0 || scheme >= 2 || retail ? vec3( 0.36, 0.38, 0.4 ) : trimTint * 1.05;
      vec3 revealCol = alb * 0.62;
      if ( door ) {
        // Roll-up door: ribbed steel from the trim sheet in a dark steel jamb.
        vec2 tuv = fcTrimUV( q.x, fract( q.y ), 4.0, 6.0 );
        vec3 doorCol = texture( fcAlbedo, vec3( tuv, float( FC_TRIM ) ) ).rgb * mix( trimTint, vec3( 0.75, 0.77, 0.78 ), 0.5 );
        doorCol *= 1.0 - 0.25 * wear * ( 1.0 - smoothstep( 0.0, 1.2, q.y ) );
        vec3 dn = nT;
        float dr = rough;
        if ( fcTier.y > 0.0 ) dn = fcLayerNormal( FC_TRIM, tuv, dr );
        alb = mix( alb, vec3( 0.18, 0.19, 0.2 ), frame + reveal );
        alb = mix( alb, doorCol, pane );
        nT = normalize( mix( nT, dn, pane ) );
        rough = mix( rough, 0.5, pane );
        metal = mix( metal, 0.35, pane );
        ao *= 1.0 - 0.35 * reveal;
      } else if ( glass ) {
        vec3 gAlb = alb, gEmit = vec3( 0.0 );
        float gRough = rough;
        vec3 room = vec3( bw, rh, roomDepth );
        vec2 p = vec2( g.x + 0.5 * bw, g.y );
        vec2 glassUV = vec2( ( g.x + hw ) / ( 2.0 * hw ), ( g.y - y0 ) / max( y1 - y0, 0.01 ) );
        fcGlass( p, room, roomKind, vec3( bi, si, seed * 53.0 + float( bit ) * 7.0 ), glassUV, Vt, Vw, Nw, Rw, Bw, far, tinted,
                 gAlb, gEmit, gRough );
        alb = mix( alb, revealCol, reveal );
        alb = mix( alb, frameCol, frame );
        alb = mix( alb, gAlb, pane );
        emit = gEmit * pane;
        rough = mix( mix( rough, 0.4, frame ), gRough, pane );
        metal = mix( metal, ( flags & 64 ) != 0 || scheme >= 2 || retail ? 0.5 : 0.0, frame ) * ( 1.0 - pane );
        nT = normalize( mix( nT, vec3( 0.0, 0.0, 1.0 ), pane + frame ) );
        ao *= 1.0 - 0.45 * reveal;
      }
      // Precast sill under punched windows, with its shadow line and the rain streaks it sheds.
      if ( sill && !door ) {
        float s = fcBox( q, vec2( - hw - 0.06, y0 - 0.07 ), vec2( hw + 0.06, y0 ), fw ) * ( 1.0 - far );
        float shadow = fcBox( q, vec2( - hw - 0.06, y0 - 0.16 ), vec2( hw + 0.06, y0 - 0.07 ), fw ) * ( 1.0 - far );
        vec2 suv = fcTrimUV( q.x, ( q.y - y0 + 0.07 ) / 0.07, 1.0, 2.0 );
        vec3 sillCol = texture( fcAlbedo, vec3( suv, float( FC_TRIM ) ) ).rgb * trimTint;
        alb = mix( alb, sillCol, s );
        nT = normalize( mix( nT, vec3( 0.0, 0.55, 0.83 ), s ) );
        ao *= 1.0 - 0.35 * shadow;
        float below = y0 - 0.07 - q.y;
        float streak = step( abs( q.x ), hw ) * smoothstep( 1.8, 0.0, below ) * step( 0.0, below );
        streak *= smoothstep( 0.35, 0.85, fcNoise( vec2( q.x * 9.0 + bi * 3.1, 0.3 + si ) ) );
        alb *= 1.0 - 0.16 * wear * streak * ( 1.0 - far );
      }
      // Shop sign band above a shop front: a coloured fascia with lettering, lit at night.
      if ( retail ) {
        float band = fcBox( q, vec2( - 0.5 * bw + 0.08, gnd - 0.95 ), vec2( 0.5 * bw - 0.08, gnd - 0.22 ), fw );
        float hs = fcHash( vec3( bi, seed * 29.0, float( bit ) ) );
        vec3 signCol = mix( vec3( 0.08, 0.1, 0.14 ), mix( vec3( 0.55, 0.08, 0.06 ), vec3( 0.06, 0.25, 0.4 ), step( 0.5, fract( hs * 7.0 ) ) ), step( 0.45, hs ) );
        float letters = step( 0.42, fcHash( vec3( floor( q.x * 3.2 ), bi, 9.0 ) ) ) * fcBox( q, vec2( - 0.32 * bw, gnd - 0.75 ), vec2( 0.32 * bw, gnd - 0.42 ), fw );
        letters = mix( letters, 0.3, far );
        vec3 letterCol = vec3( 0.95, 0.93, 0.86 );
        alb = mix( alb, mix( signCol, letterCol, letters ), band );
        emit += band * letters * letterCol * fcLight.x * 1.6 * step( 0.25, hs );
        rough = mix( rough, 0.35, band );
        nT = normalize( mix( nT, vec3( 0.0, 0.0, 1.0 ), band ) );
        float kick = fcBox( q, vec2( - hw, 0.0 ), vec2( hw, y0 ), fw ) * step( 0.1, y0 );
        vec2 kuv = fcTrimUV( q.x, q.y / max( y0, 0.01 ), 7.0, 8.0 );
        alb = mix( alb, texture( fcAlbedo, vec3( kuv, float( FC_TRIM ) ) ).rgb * 0.55, kick );
        metal = mix( metal, 0.6, kick );
      }
    }
    // A plaster band at each slab line on banded walls, and a drip line under the parapet.
    if ( scheme == 2 && !ground && f.y < top ) alb *= 1.0 - 0.05 * fcBand( ly, 0.0, 0.06, fw.y ) * ( 1.0 - far );
    if ( f.y > top - 0.05 ) {
      float drip = fcBand( f.y, top - 0.02, top + 0.06, fw.y );
      nT = normalize( mix( nT, vec3( 0.0, - 0.5, 0.86 ), drip * ( 1.0 - far ) ) );
      alb *= 1.0 - 0.1 * wear * smoothstep( top + 0.6, top, f.y );
    }
  }
  if ( roofTop && base == FC_MEMBRANE ) {
    // Membrane roof: a smooth sheet (the source texture only as a faint grain) in two-metre rolls with lapped seams and
    // ponding stains, all kept off the coping rim.
    float sheet = 1.0 - rim;
    vec3 plain = baseTint * ( 0.93 + 0.14 * macro );
    alb = mix( alb, mix( plain, alb, 0.3 ), sheet );
    nT = normalize( mix( nT, mix( vec3( 0.0, 0.0, 1.0 ), nT, 0.3 ), sheet ) );
    float seam = fcBand( fract( fm.x * 0.5 ), 0.0, 0.02, fw.x * 0.5 );
    float pond = smoothstep( 0.55, 0.8, fcNoise( fm * 0.35 + seed * 9.0 ) );
    alb *= 1.0 - ( 0.1 * seam + 0.16 * wear * pond ) * sheet;
  }

  fcAlb = alb;
  fcRough = clamp( rough, 0.04, 1.0 );
  fcMetal = metal;
  fcNw = normalize( Rw * nT.x + Bw * nT.y + Nw * nT.z );
  fcEmit = emit;
  fcAO = ao;
  fcOn = 1.0;
}
`;

const FRAGMENT_COLOR = /* glsl */`
if ( vFcA.x > 0.5 ) {
  fcFacade( diffuseColor.rgb );
  diffuseColor.rgb = fcAlb;
}
`;
const FRAGMENT_ROUGH = /* glsl */`
if ( fcOn > 0.5 ) roughnessFactor = fcRough;
`;
const FRAGMENT_METAL = /* glsl */`
if ( fcOn > 0.5 ) metalnessFactor = fcMetal;
`;
const FRAGMENT_NORMAL = /* glsl */`
if ( fcOn > 0.5 ) normal = normalize( ( viewMatrix * vec4( fcNw, 0.0 ) ).xyz );
`;
const FRAGMENT_EMIT = /* glsl */`
totalEmissiveRadiance += fcEmit;
`;
const FRAGMENT_AO = /* glsl */`
reflectedLight.indirectDiffuse *= fcAO;
reflectedLight.directDiffuse *= mix( 1.0, fcAO, 0.6 );
`;

function inject(source, edits, label) {
  let out = source;
  for (const [anchor, code, before = false] of edits) {
    if (!out.includes(anchor)) throw new Error(`facades: ${label} shader has no "${anchor}" (three.js chunk names changed?)`);
    out = out.replace(anchor, before ? `${code}\n${anchor}` : `${anchor}\n${code}`);
  }
  return out;
}

/** The GLSL pieces, for tests and for hosts that build their own ShaderMaterial. */
export const CHUNKS = Object.freeze({ VERTEX_HEAD, VERTEX_BODY, FRAGMENT_HEAD, FRAGMENT_COLOR, FRAGMENT_ROUGH, FRAGMENT_METAL,
  FRAGMENT_NORMAL, FRAGMENT_EMIT, FRAGMENT_AO });

/** Edits a three.js vertex/fragment shader pair in place (shader = the onBeforeCompile argument). */
export function patchShaderSource(shader) {
  shader.vertexShader = inject(shader.vertexShader, [
    ['#include <common>', VERTEX_HEAD],
    ['#include <project_vertex>', VERTEX_BODY],
  ], 'vertex');
  shader.fragmentShader = inject(shader.fragmentShader, [
    ['#include <common>', FRAGMENT_HEAD],
    ['#include <color_fragment>', FRAGMENT_COLOR],
    ['#include <roughnessmap_fragment>', FRAGMENT_ROUGH],
    ['#include <metalnessmap_fragment>', FRAGMENT_METAL],
    ['#include <normal_fragment_maps>', FRAGMENT_NORMAL],
    ['#include <emissivemap_fragment>', FRAGMENT_EMIT],
    ['#include <aomap_fragment>', FRAGMENT_AO],
  ], 'fragment');
  return shader;
}

/**
 * Patches a MeshStandardMaterial (once) to draw facades from the per-instance attributes in params.js. Chains with the
 * material's own onBeforeCompile and extends its program cache key, so call it before other hooks that read the key
 * (weather/three-wet.js). Instances whose facadeA.x is 0 keep the material's plain shading.
 * @param {object} material a MeshStandardMaterial (or MeshPhysicalMaterial)
 * @param {object} uniforms the shared uniform set (runtime.js createFacadeUniforms)
 */
export function patchFacadeMaterial(material, uniforms) {
  if (!material?.isMeshStandardMaterial) throw new TypeError('patchFacadeMaterial needs a MeshStandardMaterial');
  if (material.userData.facade) return material;
  const baseKey = material.customProgramCacheKey();
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    previous?.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    patchShaderSource(shader);
  };
  material.customProgramCacheKey = () => `${baseKey}|${SHADER_VERSION}`;
  material.userData.facade = SHADER_VERSION;
  return material;
}

export { KIND_CARDS };
