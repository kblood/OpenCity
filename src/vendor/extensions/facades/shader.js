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
#define FC_BLOCK ${LAYERS.indexOf('block')}
#define FC_STUCCO ${LAYERS.indexOf('stucco')}
#define FC_BRICK ${LAYERS.indexOf('brick')}
#define FC_CONCRETE ${LAYERS.indexOf('concrete')}
uniform highp sampler2DArray fcAlbedo;
uniform highp sampler2DArray fcNormal;
uniform highp sampler2DArray fcRooms;
uniform highp sampler2DArray fcSigns;
uniform vec4 fcLayer[ FC_LAYERS ];
uniform vec3 fcMean[ FC_LAYERS ];
uniform vec2 fcKind[ FC_KINDS ];
uniform vec4 fcTier;
uniform vec4 fcLight;
uniform vec4 fcCard;
uniform vec4 fcSign;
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
// Glass colour of the facade being shaded: what the reflection and the room behind tinted glass are multiplied by, and an
// extra share of reflection (curtain-wall towers set their own; see fcFacade).
vec3 fcGlassEnv = vec3( 0.75, 0.9, 0.95 );
vec3 fcGlassRoom = vec3( 0.42, 0.52, 0.52 );
float fcGlassF0 = 0.0;
// How far the storeys have shrunk to a pixel (0 elsewhere): fcGlass then lights a window by its building's mean instead
// of its storey's.
float fcFarY = 0.0;
// How far a run of six bays has merged into a pixel (0 elsewhere): until then a far window is lit by its run, so a far wall
// keeps whole lit and dark stretches of a floor (bright against the wall) instead of a flat mean.
float fcFarRun = 0.0;
// Direction to the sun (world space; the brightest directional light, set before fcFacade) and how much of the direct
// light this fragment gets: window openings shade their own set-back frame and glass (see the window grid).
vec3 fcSunW = vec3( 0.36, 0.8, 0.48 );
float fcShade = 1.0;
// Share of the pane in that sun shade (by day): the blinds, nets and room just behind the glass are darker there.
float fcSunBand = 0.0;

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
  // How many rooms are lit: the facade's share, times a per-building factor (an office tower that has gone home, one in
  // five nearly dark; a block of flats where everyone is in), times a per-storey one (a cleaning crew on one floor, a
  // dark floor to let), times a per-section one (about 12 bays by 4 storeys: one tenant's offices, one stair of flats).
  // From afar, where a pixel holds several windows, a window is its run's or its building's mean (fa: bays merged,
  // fcFarY: storeys merged) - lit share, brightness and colour alike - so a far wall glows in coherent floors and
  // buildings instead of pixel speckle. The sections are never merged: they are what keeps a far skyline's windows
  // from reading as one even grid.
  float fa = smoothstep( 0.3, 1.0, far );
  float bh = fcHash( vec3( vFcA.z * 91.0, 7.7, 2.1 ) );
  float bLit = bh < 0.2 ? 0.12 + bh : 0.35 + 2.0 * ( bh - 0.2 );
  float floorLit = mix( 0.45 + 1.1 * fcHash( vec3( cell.y, vFcA.z * 91.0, 4.1 ) ), 1.0, fcFarY * fa );
  vec3 section = vec3( floor( cell.x / 12.0 + fract( bh * 7.1 ) ), floor( cell.y / 4.0 + fract( bh * 13.3 ) ), cell.z + 5.3 );
  float litProb = clamp( vFcC.w * bLit * floorLit * ( 0.3 + 1.4 * fcHash( section ) ), 0.0, 1.0 );
  vec3 run = vec3( floor( cell.x / 6.0 ), cell.y, cell.z + 2.9 );
  float rh = fcHash( run ), rFar = max( fcFarRun, fcFarY );
  float lit = mix( step( h2, litProb ), mix( step( rh, litProb ), litProb, rFar ), fa );
  // Every lit room has its own light: warm lamps, warm-white and neutral bulbs, the odd cool tube, the blue of a television.
  // Offices run neutral to cool, shops warm white. Brightness varies from a lamp in a back room to a fully lit front room.
  float hc = fract( h3 * 41.7 );
  bool office = kind > 1.5 && kind < 2.5, shop = kind > 3.5 && kind < 4.5;
  vec3 lamp = hc < 0.38 ? vec3( 1.0, 0.68, 0.4 ) : hc < 0.62 ? vec3( 1.0, 0.8, 0.56 ) : hc < 0.78 ? vec3( 1.0, 0.9, 0.76 )
            : hc < 0.92 ? vec3( 0.84, 0.92, 1.0 ) : vec3( 0.46, 0.58, 1.0 );
  float tv = office || shop ? 0.0 : step( 0.92, hc );
  if ( office ) lamp = hc < 0.55 ? vec3( 1.0, 0.93, 0.82 ) : vec3( 0.86, 0.93, 1.0 );
  if ( shop ) lamp = vec3( 1.0, 0.9, 0.76 );
  // The means of the draws above (lamp mix by room kind, brightness, television share).
  // A run's lamps: an office floor warm white or cool, a row of flats warm lamps, warm white or the odd cool one.
  float rc = fract( rh * 41.7 );
  vec3 runLamp = office ? ( rc < 0.55 ? vec3( 1.0, 0.93, 0.82 ) : vec3( 0.86, 0.93, 1.0 ) ) : shop ? vec3( 1.0, 0.9, 0.76 )
    : rc < 0.6 ? vec3( 1.0, 0.72, 0.45 ) : rc < 0.86 ? vec3( 1.0, 0.86, 0.68 ) : vec3( 0.86, 0.92, 1.0 );
  vec3 meanLamp = office ? vec3( 0.94, 0.93, 0.9 ) : shop ? vec3( 1.0, 0.9, 0.76 ) : vec3( 0.93, 0.77, 0.63 );
  lamp = mix( lamp, mix( runLamp, meanLamp, rFar ), fa );
  tv = mix( tv, office || shop ? 0.0 : 0.08, fa );
  float lvDay = mix( fract( h1 * 7.3 ), 0.5, fa ), lvNight = mix( fract( h1 * 13.1 ), mix( fract( rh * 13.1 ), 0.5, rFar ), fa );
  float level = mix( fcLight.y * ( 0.7 + 0.6 * lvDay ),
                     mix( 0.045, fcLight.z * ( 0.3 + 0.95 * lvNight ) * ( 1.0 - 0.6 * tv ) * ( 1.0 + 0.6 * fa ), lit ), night );
  vec3 tone = mix( vec3( 1.0 ), lamp, night );
  // After dark a room is brightest round its lamp and falls off to the far side, so a lit window is never a flat square.
  float lampAt = fract( h1 * 29.3 );
  float pool = 0.45 + 0.85 * exp( - 5.0 * ( glassUV.x - lampAt ) * ( glassUV.x - lampAt ) ) * ( 0.7 + 0.3 * clamp( glassUV.y, 0.0, 1.0 ) );
  pool = mix( 1.0, pool, night * lit * ( 1.0 - far ) * ( office ? 0.0 : 1.0 ) );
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
      // Flat picture (LOW, MINIMAL, far panes): the middle of the card, slid by the view direction and by a per-window
      // offset, so neighbouring windows show different parts of their rooms instead of one repeated picture.
      vec2 look = clamp( - v.xy / max( v.z, 0.25 ), - 1.5, 1.5 );
      uv = clamp( 0.5 + ( p0.xy - 0.5 ) * 0.62 + look * 0.12 + ( vec2( h2, fract( h1 * 5.3 ) ) - 0.5 ) * 0.16, 0.02, 0.98 );
    }
    interior = textureLod( fcRooms, vec3( uv, layer ), lod ).rgb * level * tone * pool;
    // Blinds (pulled down from the top) or curtains (drawn in from the sides), just behind the glass.
    float slat = mix( 0.78 + 0.22 * smoothstep( 0.25, 0.75, fract( p.y / 0.04 ) ), 0.9, clamp( fwidth( p.y ) / 0.03, 0.0, 1.0 ) );
    // By day about one window in five has its blinds part way down, one in seven its curtains part drawn; after dark more
    // are covered, and many of those all the way.
    float bLim = 0.2 + 0.12 * night, cLim = bLim + 0.14 + 0.08 * night;
    float drop = mix( 0.15 + 0.7 * fract( h3 * 7.31 ), 0.97, night * step( 0.55, fract( h3 * 17.9 ) ) );
    float blinds = step( h3, bLim ) * step( 1.0 - drop, glassUV.y );
    float side = mix( 0.08 + 0.24 * fract( h3 * 13.7 ), 0.5, night * step( 0.6, fract( h3 * 19.3 ) ) );
    float curtain = step( bLim, h3 ) * step( h3, cLim ) * max( step( glassUV.x, side ), step( 1.0 - side * 0.85, glassUV.x ) );
    vec3 fabric = mix( vec3( 0.78, 0.72, 0.62 ), mix( vec3( 0.45, 0.5, 0.58 ), vec3( 0.55, 0.32, 0.25 ), step( 0.5, fract( h3 * 5.1 ) ) ),
                       step( 0.4, fract( h3 * 3.3 ) ) );
    float folds = 0.82 + 0.18 * sin( glassUV.x * 60.0 + h3 * 9.0 );
    // Homes also hang sheer nets: a pale veil over most of the glass that the room shows dimly through.
    float home = step( kind, 1.5 ) + step( 2.5, kind ) * step( kind, 3.5 );
    float nets = home * step( cLim, h3 ) * step( h3, cLim + 0.16 ) * step( glassUV.y, 0.93 );
    float shade = max( blinds, curtain );
    vec3 slats = mix( mix( vec3( 0.8, 0.79, 0.76 ), vec3( 0.66, 0.62, 0.54 ), step( 0.45, fract( h3 * 23.7 ) ) ), vec3( 0.5, 0.52, 0.54 ), step( 0.8, fract( h3 * 23.7 ) ) );
    vec3 cover = blinds > 0.5 ? slats * slat : fabric * folds;
    // A blind or curtain is lit from behind the glass: dimmer than a sunlit wall by day, a soft glow at night.
    float coverLight = mix( fcLight.y * 0.95, mix( 0.02, fcLight.z * 0.42 * pool * ( 1.0 - 0.5 * tv ), lit ), night );
    interior = mix( interior, cover * coverLight * tone, shade * ( 1.0 - 0.5 * far ) );
    interior = mix( interior, vec3( 0.86, 0.85, 0.8 ) * coverLight * tone, nets * 0.6 * ( 1.0 - 0.5 * far ) );
  }
  // Each pane sits a hair off true (old sashes more than tower glazing), so neighbouring panes reflect different parts of
  // the sky and the street: from across the road a wall of windows is a mosaic, not one flat tone.
  vec3 n = normalize( Nw + ( Rw * ( h1 - 0.5 ) + Bw * ( h2 - 0.5 ) ) * mix( 0.05, 0.025, tinted ) );
  vec3 r = reflect( - Vw, n );
  float cosT = clamp( dot( n, Vw ), 0.0, 1.0 );
  float f0 = mix( 0.06, 0.09, tinted ) + fcGlassF0 * tinted;
  float fres = f0 + ( 1.0 - f0 ) * pow( 1.0 - cosT, 5.0 );
  vec3 env = r.y >= 0.0 ? mix( fcHorizon, fcZenith, pow( r.y, 0.55 ) ) : mix( fcHorizon * 0.6, fcGround, clamp( - r.y * 4.0, 0.0, 1.0 ) );
  // Buildings across the street in the reflection: a ragged skyline band above the horizon.
  float az = atan( r.z, r.x ) * 9.0 + vFcA.z * 37.0;
  float skyline = 0.04 + 0.22 * fcHash( vec3( floor( az ), 2.0, 5.0 ) );
  env = mix( env, fcGround * 1.35 + fcHorizon * 0.12, step( r.y, skyline ) * 0.75 * step( 0.0, r.y ) );
  env *= mix( vec3( 1.0 ), fcGlassEnv, tinted );
  // Tinted glass darkens the room against a bright day; after dark, with the eye set for the night street, a lit office
  // shows through it in nearly its own light (the tint keeps its hue).
  vec3 roomTint = mix( fcGlassRoom, fcGlassRoom * ( 0.85 / max( max( fcGlassRoom.r, fcGlassRoom.g ), fcGlassRoom.b ) ), night );
  interior *= mix( vec3( 1.0 ), roomTint, tinted );
  interior *= 1.0 - 0.45 * fcSunBand;
  // From further off a room is a dim hole behind a reflection: the interior fades as the window gets small.
  interior *= 1.0 - 0.5 * smoothstep( 0.0, 0.6, far ) * ( 1.0 - night );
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
  vec2 dfx = dFdx( f ), dfy = dFdy( f );

  // Curtain-wall towers: each picks its glass, its mullion colour and its rhythm (split lites, deep fins or opaque spandrel
  // bands) from its seed, so neighbouring towers never read as copies. The wall round the glass (corners, parapet, ground
  // storey, spandrels) is metal panel in the mullion colour, never the instance tint.
  vec3 mullCol = vec3( 0.36, 0.38, 0.4 );
  float cvSplit = 0.0, cvFins = 0.0, cvBand = 0.0;
  if ( scheme == 3 ) {
    float t1 = fcHash( vec3( seed * 61.0, 7.7, 2.9 ) ), t2 = fcHash( vec3( seed * 23.0, 1.3, 8.1 ) ), t3 = fcHash( vec3( seed * 47.0, 5.1, 3.3 ) );
    int gk = int( t1 * 6.0 );
    fcGlassEnv = gk == 0 ? vec3( 0.75, 0.9, 0.95 ) : gk == 1 ? vec3( 0.86, 0.88, 0.89 ) : gk == 2 ? vec3( 0.95, 0.82, 0.66 )
               : gk == 3 ? vec3( 0.74, 0.93, 0.82 ) : gk == 4 ? vec3( 0.62, 0.76, 0.98 ) : vec3( 0.96, 0.98, 1.0 );
    fcGlassRoom = gk == 0 ? vec3( 0.42, 0.52, 0.52 ) : gk == 1 ? vec3( 0.46, 0.47, 0.48 ) : gk == 2 ? vec3( 0.52, 0.42, 0.32 )
                : gk == 3 ? vec3( 0.4, 0.53, 0.44 ) : gk == 4 ? vec3( 0.3, 0.36, 0.52 ) : vec3( 0.36, 0.38, 0.4 );
    fcGlassF0 = gk == 5 ? 0.09 : gk == 4 ? 0.04 : 0.0;
    mullCol = t2 < 0.3 ? vec3( 0.56, 0.58, 0.6 ) : t2 < 0.52 ? vec3( 0.12, 0.1, 0.08 ) : t2 < 0.72 ? vec3( 0.045, 0.045, 0.05 )
            : t2 < 0.86 ? vec3( 0.8, 0.8, 0.78 ) : vec3( 0.36, 0.38, 0.4 );
    cvSplit = step( 0.5, t3 );
    cvFins = step( 0.72, fract( t3 * 7.3 ) );
    cvBand = step( 0.62, fract( t3 * 3.7 ) ) * ( 1.0 - cvFins );
  }

  // Base material: the wall layer (the roof layer on top faces). A membrane roof does not take the wall colour: each
  // building gets its own sheet, from white TPO through weathered grey to the odd dark bitumen deck.
  int base = layer;
  bool roofTop = nL.y > 0.7 && vFcD.y > 0.5 && scheme != 5 && scheme != 7;
  if ( roofTop ) base = int( vFcD.y - 0.5 );
  vec3 baseTint = tint;
  if ( roofTop && base == FC_MEMBRANE ) {
    float rv = fcHash( vec3( seed * 31.7, 4.1, 1.3 ) );
    // A city seen from above is a mix: dark bitumen decks, weathered grey gravel and the paler modern membranes.
    baseTint = rv < 0.3 ? mix( vec3( 0.12, 0.12, 0.125 ), vec3( 0.2, 0.2, 0.21 ), rv / 0.3 )
      : rv < 0.6 ? mix( vec3( 0.3, 0.3, 0.29 ), vec3( 0.42, 0.41, 0.39 ), ( rv - 0.3 ) / 0.3 )
      : mix( vec3( 0.5, 0.5, 0.49 ), vec3( 0.8, 0.8, 0.78 ), ( rv - 0.6 ) / 0.4 );
  }
  vec2 uv = fm * fcLayer[ base ].x + vec2( seed * 7.31, seed * 3.17 );
  if ( base == FC_BLOCK ) uv.x *= 1.5;
  vec3 alb = fcLayerAlbedo( base, uv, baseTint );
  if ( base == FC_BLOCK ) alb = mix( baseTint, alb, 0.38 );
  float rough = 0.85;
  vec3 nT = vec3( 0.0, 0.0, 1.0 );
  if ( fcTier.y > 0.0 ) nT = fcLayerNormal( base, uv, rough );
  else rough = texture( fcNormal, vec3( uv, float( base ) ) ).b;
  float metal = fcLayer[ base ].w;
  vec3 emit = vec3( 0.0 );
  float ao = 1.0;
  if ( scheme == 3 && vertical ) {
    // Factory-finished metal: one even colour with a faint drift across the wall (each panel gets its own shade in the
    // grid below), never blotches. After dark the street lamps light the lowest storeys only; higher up a panel sees
    // nothing but the night sky and goes dark round the lit offices.
    alb = mullCol * ( 0.97 + 0.06 * fcNoise( fm * 0.08 + seed * 9.0 ) ) * ( 1.0 - 0.6 * fcLight.x * smoothstep( 4.0, 14.0, f.y ) );
    nT = vec3( 0.0, 0.0, 1.0 );
    rough = 0.42;
    metal = 0.2;
  }
  if ( base == FC_CONCRETE && vertical && scheme != 3 ) {
    // Board-formed or precast concrete: form-tie holes on a 0.6 m grid (gone before they get finer than a pixel) and, on a
    // wall without a window grid, a sealed panel joint every few metres (the grid below puts them on its bays and storeys).
    vec2 tp = abs( fract( fm / 0.6 + 0.5 ) - 0.5 ) * 0.6;
    float tie = ( 1.0 - smoothstep( 0.014, 0.014 + max( fw.x, fw.y ), length( tp ) ) ) * ( 1.0 - smoothstep( 0.006, 0.02, max( fw.x, fw.y ) ) );
    float joint = 0.0;
    if ( world || scheme < 1 || scheme > 4 ) {
      vec2 pw = vec2( 3.6 + 2.6 * step( 0.5, fract( seed * 5.7 ) ), 3.0 );
      vec2 pj = abs( fract( fm / pw + 0.5 ) - 0.5 ) * pw;
      vec2 jl = 1.0 - smoothstep( vec2( 0.012 ) - 0.5 * fw, vec2( 0.012 ) + 0.5 * fw, pj );
      joint = max( jl.x, 0.6 * jl.y ) * ( 1.0 - smoothstep( 0.04, 0.12, max( fw.x, fw.y ) ) );
    }
    alb *= 1.0 - 0.32 * joint - 0.3 * tie;
    ao *= 1.0 - 0.2 * joint;
  }

  if ( roofTop && base == FC_MEMBRANE && L > 4.0 && H > 4.0 ) {
    // A flat roof: membrane seams every 1.8 m and, on some 7 m cells clear of the edges, a rooftop unit (HVAC, a hatch)
    // painted as a lighter block with its shadow, so a skyline seen from above is not a row of blank lids.
    float fade = 1.0 - smoothstep( 0.05, 0.2, max( fw.x, fw.y ) );
    float sj = abs( fract( f.x / 1.8 + 0.5 ) - 0.5 ) * 1.8;
    alb *= 1.0 - 0.1 * ( 1.0 - smoothstep( 0.01 - 0.5 * fw.x, 0.01 + 0.5 * fw.x, sj ) ) * fade;
    vec2 rc = floor( f / 7.0 );
    float hr = fcHash( vec3( rc, seed * 41.0 + 3.0 ) );
    if ( hr < 0.4 && rc.x * 7.0 > 0.9 && rc.y * 7.0 > 0.9 && rc.x * 7.0 + 7.0 < L - 0.9 && rc.y * 7.0 + 7.0 < H - 0.9 ) {
      vec2 size = vec2( 1.4, 1.1 ) + vec2( fract( hr * 17.3 ), fract( hr * 29.1 ) ) * vec2( 1.6, 1.1 );
      vec2 lo = rc * 7.0 + 0.8 + vec2( fract( hr * 5.3 ), fract( hr * 9.7 ) ) * ( 5.4 - size );
      float unit = fcBox( f, lo, lo + size, fw );
      float drop = fcBox( f, lo + vec2( 0.3, - 0.45 ), lo + size + vec2( 0.3, - 0.45 ), fw ) * ( 1.0 - unit );
      vec3 unitCol = vec3( 0.62, 0.63, 0.62 ) * ( 0.85 + 0.3 * fract( hr * 3.1 ) );
      alb = mix( alb, unitCol, unit );
      alb *= 1.0 - 0.45 * drop;
      metal = mix( metal, 0.4, unit );
    }
  }
  // Weathering: large-scale blotches, rain splash at the foot of a wall, streaks run down from the parapet.
  float macro = fcNoise( vFcWorld.xz * 0.09 + vec2( vFcWorld.y * 0.05, seed * 13.0 ) );
  alb *= 1.0 + ( macro - 0.5 ) * 0.34 * wear;
  if ( vertical ) {
    // Splash sits on the ground: world-mapped boxes (wall pieces above openings, kit shells) take it from world height.
    float above = world ? vFcWorld.y - 0.1 : f.y;
    // A ragged splash band of road dirt at the foot with a tide line on top, over a softer grime gradient that climbs two
    // or three metres and fades out.
    float splashH = 0.35 + 0.55 * fcNoise( vec2( fm.x * 0.7, 2.5 ) );
    float splash = 1.0 - smoothstep( splashH * 0.55, splashH, above );
    float climb = 1.0 - smoothstep( 0.0, 1.8 + 1.4 * fcNoise( vec2( fm.x * 0.25, 7.5 ) ), above );
    float dirt = min( 1.0, wear * 1.5 );
    float grime = dirt * ( 0.75 * splash * ( 0.65 + 0.35 * fcNoise( vec2( fm.x * 1.3, above * 3.0 ) ) ) + 0.42 * climb * climb );
    alb *= mix( vec3( 1.0 ), vec3( 0.38, 0.36, 0.31 ), clamp( grime, 0.0, 0.85 ) );
    // Irregular columns of grime, each its own length, fading as they run down the wall.
    float run = 1.5 + 8.0 * fcNoise( vec2( fm.x * 0.45 + seed * 7.0, 4.0 ) );
    float column = smoothstep( 0.42, 0.72, fcNoise( vec2( fm.x * 1.7 + seed * 11.0, seed * 5.0 ) ) );
    column *= 0.55 + 0.45 * fcNoise( vec2( fm.x * 6.1 + seed * 3.0, f.y * 0.35 ) );
    alb *= 1.0 - 0.42 * wear * column * ( 1.0 - smoothstep( 0.0, run, H - f.y ) );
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
      // The pane's centre in world space: the per-room ids hang off it, so no id boundary ever crosses a pane.
      vec3 paneMid = vFcWorld - Rw * ( f.x - 0.5 * L ) - Bw * ( f.y - 0.5 * H );
      float ri = 0.0;
      vec2 gUV = f / vec2( L, H );
      bool openPlan = ( flags & 512 ) != 0;
      vec3 cell = vec3( floor( paneMid.xz * 0.5 ), seed * 17.0 + floor( paneMid.y / 3.0 ) );
      if ( openPlan ) {
        // Open plan: wide rooms laid out along the wall in world space, shared by every pane in front of them.
        float along = dot( vFcWorld, Rw ) + seed * 37.0;
        ri = floor( along / room.x );
        p.x = along - ri * room.x;
        cell = vec3( ri * 7.0, floor( dot( paneMid, Nw ) * 0.5 ) * 3.0 + floor( paneMid.y / 3.0 ), seed * 17.0 );
      } else if ( L > room.x * 1.5 ) {
        // A pane wider than one room (a ribbon or curtain run) looks into a row of rooms, one per bay.
        float rw = L / floor( L / room.x + 0.5 );
        ri = floor( f.x / rw );
        p.x = f.x - ri * rw;
        room.x = rw;
        gUV.x = p.x / rw;
        cell.xy += ri * 7.0;
      }
      float far = smoothstep( 0.15, 0.6, fw.x / max( room.x, 0.1 ) );
      float frame = 1.0 - fcBox( f, vec2( 0.035 ), vec2( L, H ) - 0.035, fw );
      vec3 gAlb = alb, gEmit = vec3( 0.0 );
      float gRough = rough;
      fcGlass( p, room, vFcD.x, cell, gUV, Vt, Vw, Nw, Rw, Bw, far, ( flags & 1024 ) != 0 ? 1.0 : 0.0, gAlb, gEmit, gRough );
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
    // A wall seen at a slant (a tower's side face, a street wall looking along it) shrinks across only: its bays merge
    // into a pixel long before its storeys do. The grid then keeps its rows (window bands, spandrels, sills) and
    // averages along them; only when the storeys merge too does it become one flat average.
    float farY = smoothstep( 0.12, 0.5, fw.y / max( vFcB.y, 0.5 ) );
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
      if ( scheme == 1 ) { hw = 0.5 * min( vFcC.x, bw - 0.6 ); y0 = vFcC.y; y1 = min( vFcC.z, sh - 0.3 ); recess = base == FC_BRICK ? 0.2 : 0.15; }
      else if ( scheme == 2 ) { hw = 0.5 * bw + 0.02; y0 = vFcC.y; y1 = min( vFcC.z, sh - 0.25 ); recess = 0.05; frameW = 0.045; }
      else if ( scheme == 3 ) {
        hw = 0.5 * bw + 0.02; y0 = cvBand > 0.5 ? 1.05 : 0.0; y1 = sh; recess = 0.02; frameW = mix( 0.035, 0.085, cvFins );
        tinted = 1.0; roomDepth = 6.0;
      }
      else if ( si > ns - 1.5 ) { hw = 0.5 * bw - 0.3; y0 = sh - 1.3; y1 = sh - 0.45; glass = true; roomKind = 5.0; }
    }
    float coverage = clamp( 2.0 * hw / bw, 0.0, 1.0 ) * clamp( ( y1 - y0 ) / rh, 0.0, 1.0 );
    if ( street && ( flags & 256 ) != 0 ) hw = 0.0;
    // Curtain-wall office floors are open plan: runs of three to six bays look into one wide room with one light, so a lit
    // floor reads as a band of offices, not as scattered single cells.
    float cellX = bi, runStart = bi, span = 1.0;
    if ( scheme == 3 && !ground ) {
      span = 2.0 + floor( fcHash( vec3( si, seed * 19.0, float( bit ) ) ) * 3.0 );
      float shift = floor( fcHash( vec3( si, seed * 7.0, 2.0 ) ) * span );
      cellX = floor( ( bi + shift ) / span );
      runStart = cellX * span - shift;
    }
    if ( base == FC_CONCRETE && f.y < top && scheme != 3 ) {
      // Precast panels: one per bay and storey, a sealed joint round each.
      float jx = inside ? 1.0 - smoothstep( 0.012 - 0.5 * fw.x, 0.012 + 0.5 * fw.x, 0.5 * bw - abs( lx ) ) : 0.0;
      float jy = ground ? 0.0 : 1.0 - smoothstep( 0.012 - 0.5 * fw.y, 0.012 + 0.5 * fw.y, min( ly, sh - ly ) );
      float joint = max( jx, jy ) * ( 1.0 - smoothstep( 0.04, 0.12, max( fw.x, fw.y ) ) );
      alb *= 1.0 - 0.32 * joint;
      ao *= 1.0 - 0.2 * joint;
    }
    if ( hw > 0.0 && inside ) {
      vec2 q = vec2( lx, ly );
      // Curtain-wall spandrels: each panel its own shade, as panels from different batches are.
      if ( scheme == 3 && !ground ) alb *= 1.0 + ( fcHash( vec3( bi, si, seed * 13.0 ) ) - 0.5 ) * 0.07 * ( 1.0 - far );
      float open = fcBox( q, vec2( - hw, y0 ), vec2( hw, y1 ), fw );
      vec2 off = - Vt.xy / max( Vt.z, 0.08 ) * recess;
      vec2 g = q + off;
      float onPlane = fcBox( g, vec2( - hw, y0 ), vec2( hw, y1 ), fw );
      float pane = fcBox( g, vec2( - hw + frameW, y0 + frameW ), vec2( hw - frameW, y1 - frameW ), fw );
      // Mullions: one down the middle of wide openings, a transom in shop fronts and curtain walls (rail: the
      // horizontal ones, which a slanted view still resolves).
      float mull = 1.0, rail = 1.0;
      if ( retail ) rail *= 1.0 - fcBand( g.y, y1 - 0.75, y1 - 0.68, fw.y );
      if ( scheme == 3 && !ground ) rail *= 1.0 - fcBand( g.y, 0.9, 0.96, fw.y );
      if ( scheme == 3 && !ground && cvSplit > 0.5 && bw > 2.1 ) mull *= 1.0 - fcBand( g.x, - 0.025, 0.025, fw.x );
      if ( 2.0 * hw > ( scheme == 1 && !ground ? 1.3 : 2.2 ) && !door && scheme != 3 ) mull *= 1.0 - fcBand( g.x, - 0.03, 0.03, fw.x );
      // Punched windows are hung sashes: a meeting rail a little above the middle.
      if ( scheme == 1 && !retail && !door && y1 - y0 < 2.2 ) { float mr = mix( y0, y1, 0.56 ); rail *= 1.0 - fcBand( g.y, mr - 0.03, mr + 0.03, fw.y ); }
      if ( scheme == 3 && !ground && g.y < 0.93 ) roomKind = 0.0;
      pane *= mull * rail;
      float frame = onPlane - pane;
      float reveal = open * ( 1.0 - onPlane );
      // Far away the grid becomes its average, so it never shimmers: same colour, no pattern finer than a pixel. Across
      // the wall first (one row: the share of the bay that is glass, and frame), then up it as well.
      float cx = clamp( 2.0 * hw / bw, 0.0, 1.0 ), cxPane = clamp( 2.0 * ( hw - frameW ) / bw, 0.0, 1.0 ) * 0.96;
      float rowPane = cxPane * fcBand( g.y, y0 + frameW, y1 - frameW, fw.y ) * rail;
      float rowFrame = cx * fcBand( g.y, y0, y1, fw.y ) - rowPane;
      pane = mix( mix( pane, rowPane, far ), coverage * 0.88, farY * far );
      frame = mix( mix( frame, rowFrame, far ), coverage * 0.12, farY * far );
      reveal *= 1.0 - far;
      // The opening is a hole in the wall: its head and jambs hide the sky from the frame and glass next to them, and the
      // head soffit (the reveal seen from below) is the darkest part of it.
      float depth = recess * 1.8 + 0.05;
      float headShade = 1.0 - smoothstep( 0.0, depth, y1 - frameW - g.y );
      float jambShade = 1.0 - smoothstep( 0.0, depth * 0.55, hw - frameW - abs( g.x ) );
      bool atHead = y1 - q.y < min( q.y - y0, hw - abs( q.x ) );
      if ( scheme != 3 && !retail ) ao *= 1.0 - onPlane * clamp( 0.5 * headShade + 0.22 * jambShade, 0.0, 0.6 ) * ( 1.0 - far );
      // Sun shade inside the opening. The frame and glass sit one recess behind the wall face, so they are in shade wherever
      // the ray to the sun leaves through the wall rather than through the hole: an L of shade along the head and one
      // jamb, whose width follows the sun. From 30 to 120 m, where the reveal itself is a pixel wide, that L is what reads
      // as a deep window. Of the reveal the viewer sees, the head soffit is always shaded, a jamb when it faces away.
      if ( scheme != 3 ) {
        vec3 sT = vec3( dot( fcSunW, Rw ), dot( fcSunW, Bw ), dot( fcSunW, Nw ) );
        if ( sT.z > 0.02 ) {
          vec2 sunOff = sT.xy / sT.z * recess;
          sunOff *= min( 1.0, 0.9 / max( length( sunOff ), 1e-3 ) );
          float sunLit = fcBox( g + sunOff, vec2( - hw, y0 ), vec2( hw, y1 ), fw );
          float dTop = y1 - q.y, dBot = q.y - y0, dSide = hw - abs( q.x );
          float jamb = dTop < min( dBot, dSide ) ? 1.0 : dSide < dBot ? step( 0.0, q.x * sT.x ) : step( sT.y, 0.0 );
          float inShade = max( onPlane * ( 1.0 - sunLit ), reveal * jamb );
          float mean = coverage * clamp( abs( sunOff.y ) / max( y1 - y0, 0.1 ) + abs( sunOff.x ) / max( 2.0 * hw, 0.1 ), 0.0, 1.0 );
          fcSunBand = mix( inShade, mean, far ) * ( 1.0 - fcLight.x );
          fcShade = 1.0 - 0.92 * fcSunBand;
        }
      }
      vec3 frameCol = scheme == 3 && !ground ? mullCol : ( flags & 64 ) != 0 || scheme >= 2 || retail ? vec3( 0.36, 0.38, 0.4 ) : trimTint * 1.05;
      vec3 revealCol = alb * ( atHead ? 0.4 : 0.62 );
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
        vec3 room = vec3( bw * span, rh, roomDepth );
        vec2 p = vec2( g.x + 0.5 * bw + ( bi - runStart ) * bw, g.y );
        vec2 glassUV = vec2( ( g.x + hw ) / ( 2.0 * hw ), ( g.y - y0 ) / max( y1 - y0, 0.01 ) );
        // Lit floors stay whole runs until a storey (a run) is about a pixel, well past where the panes merge (farY).
        fcFarY = smoothstep( 0.45, 1.0, fw.y / max( vFcB.y, 0.5 ) );
        fcFarRun = smoothstep( 0.45, 1.0, fw.x / ( bw * 6.0 ) );
        fcGlass( p, room, roomKind, vec3( cellX, si, seed * 53.0 + float( bit ) * 7.0 ), glassUV, Vt, Vw, Nw, Rw, Bw, far, tinted,
                 gAlb, gEmit, gRough );
        fcFarY = 0.0; fcFarRun = 0.0;
        // The opening is a hole in the wall: its head and jambs shade the glass next to them and hide the sky there. From
        // across the street, where the jamb itself is thinner than a pixel, that shadow is what reads as depth.
        if ( scheme != 3 && !retail ) gEmit *= 1.0 - clamp( 0.62 * headShade + 0.3 * jambShade, 0.0, 0.72 ) * ( 1.0 - far );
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
        float head = fcBox( q, vec2( - hw - 0.1, y1 ), vec2( hw + 0.1, y1 + ( base == FC_BRICK ? 0.22 : 0.16 ) ), fw ) * ( 1.0 - far );
        float surround = base == FC_STUCCO ? fcBox( q, vec2( - hw - 0.1, y0 ), vec2( hw + 0.1, y1 ), fw ) * ( 1.0 - open ) * ( 1.0 - far ) : 0.0;
        vec3 headCol = base == FC_BRICK ? alb * vec3( 0.78, 0.74, 0.72 ) : trimTint * 1.04;
        alb = mix( alb, headCol, max( head, surround ) );
        float s = fcBox( q, vec2( - hw - 0.08, y0 - 0.1 ), vec2( hw + 0.08, y0 ), fw ) * ( 1.0 - far );
        float shadow = fcBox( q, vec2( - hw - 0.08, y0 - 0.2 ), vec2( hw + 0.08, y0 - 0.1 ), fw ) * ( 1.0 - far );
        vec2 suv = fcTrimUV( q.x, ( q.y - y0 + 0.1 ) / 0.1, 1.0, 2.0 );
        vec3 sillCol = texture( fcAlbedo, vec3( suv, float( FC_TRIM ) ) ).rgb * trimTint;
        alb = mix( alb, sillCol, s );
        nT = normalize( mix( nT, vec3( 0.0, 0.55, 0.83 ), s ) );
        ao *= 1.0 - 0.35 * shadow;
        // Rain runs off the sill ends: a dirty tail under each corner and a fainter wash between them, running on down into
        // the storey below (so this storey also carries the tails of the window above it).
        float tails = 0.0;
        for ( int k = 0; k < 2; k++ ) {
          if ( k == 1 && ( ground || si > ns - 1.5 ) ) continue;
          float below = y0 - 0.1 + float( k ) * sh - q.y;
          float len = 1.3 + 1.6 * fcHash( vec3( bi, si + float( k ), seed * 5.0 ) );
          // Each sill sheds its own amount: some windows leave clean brick, a few heavy stains.
          float fade = step( 0.0, below ) * ( 1.0 - smoothstep( 0.0, len, below ) )
                     * ( 0.15 + 0.85 * fcHash( vec3( bi + 0.5, si + float( k ), seed * 9.0 ) ) );
          float ends = max( fcBand( q.x, - hw - 0.1, - hw + 0.12, 0.1 ), fcBand( q.x, hw - 0.12, hw + 0.1, 0.1 ) );
          tails = max( tails, max( ends, 0.55 * fcBand( q.x, - hw + 0.05, hw - 0.05, 0.25 ) ) * fade );
        }
        tails *= ( 1.0 - open ) * ( 0.55 + 0.45 * fcNoise( vec2( q.x * 6.0 + bi * 3.1, q.y * 0.8 + si ) ) );
        alb *= 1.0 - 0.6 * min( 1.0, wear * 1.5 ) * tails * ( 1.0 - far );
      }
      // Shop sign over each shop front: a fascia panel (deep colours with light letters, or a light lightbox with dark ones)
      // or letters fixed straight to the wall, spelling a real shop name from the sign atlas; most are lit after dark.
      // Without the atlas (still loading, or none) the fascia stays a plain panel: never made-up lettering.
      if ( retail ) {
        float band = fcBox( q, vec2( - 0.5 * bw + 0.08, gnd - 0.95 ), vec2( 0.5 * bw - 0.08, gnd - 0.22 ), fw );
        float hs = fcHash( vec3( bi, seed * 29.0, float( bit ) ) );
        float hk = fract( hs * 7.31 ), hp = fract( hs * 13.7 );
        vec3 panel = hk < 0.14 ? vec3( 0.04, 0.07, 0.18 ) : hk < 0.27 ? vec3( 0.45, 0.05, 0.04 ) : hk < 0.38 ? vec3( 0.04, 0.18, 0.09 )
                   : hk < 0.48 ? vec3( 0.025, 0.025, 0.03 ) : hk < 0.56 ? vec3( 0.02, 0.2, 0.22 ) : hk < 0.63 ? vec3( 0.24, 0.04, 0.07 )
                   : hk < 0.7 ? vec3( 0.62, 0.24, 0.03 ) : vec3( 0.8, 0.78, 0.72 );
        bool lightbox = hk >= 0.7;
        bool onWall = hp < 0.18 && !lightbox;
        vec3 letterCol = lightbox ? ( hp < 0.45 ? vec3( 0.4, 0.04, 0.03 ) : hp < 0.75 ? vec3( 0.03, 0.07, 0.2 ) : vec3( 0.025 ) )
                       : hp < 0.8 ? vec3( 0.92, 0.9, 0.84 ) : vec3( 0.95, 0.72, 0.2 );
        if ( onWall ) letterCol = hp < 0.09 ? vec3( 0.92, 0.9, 0.84 ) : vec3( 0.55, 0.05, 0.04 );
        float letters = 0.0;
        if ( fcSign.x > 0.5 && fract( hs * 3.3 ) > 0.1 ) {
          // One name per sign, fitted to the fascia: a cell of the atlas's aspect, at most 0.52 m tall, centred on the band.
          float idx = min( floor( fract( hs * 91.7 ) * fcSign.x ), fcSign.x - 1.0 );
          float cw = min( bw - 0.5, 0.52 * fcSign.y );
          vec2 sc = vec2( cw, cw / fcSign.y );
          vec2 cuv = vec2( q.x / sc.x + 0.5, ( q.y - ( gnd - 0.585 ) ) / sc.y + 0.5 );
          vec2 gx = dfx / sc, gy = dfy / sc;
          float inCell = fcBox( cuv, vec2( 0.0 ), vec2( 1.0 ), max( abs( gx ) + abs( gy ), vec2( 1e-4 ) ) );
          letters = textureGrad( fcSigns, vec3( clamp( cuv, 0.0, 1.0 ), idx ), gx, gy ).r * inCell;
        }
        vec3 face = onWall ? alb : panel;
        alb = mix( alb, mix( face, letterCol, letters ), band );
        float shine = fcLight.x * step( 0.22, fract( hs * 5.9 ) );
        emit += band * ( lightbox ? panel * ( 1.0 - letters ) * 1.1 : letterCol * letters * 1.6 ) * shine;
        rough = mix( rough, 0.35, band * ( onWall ? 0.0 : 1.0 ) );
        nT = normalize( mix( nT, vec3( 0.0, 0.0, 1.0 ), band * ( onWall ? 0.0 : 1.0 ) ) );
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
  #if NUM_DIR_LIGHTS > 0
  {
    float fcBest = - 1.0;
    for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
      float lum = dot( directionalLights[ i ].color, vec3( 0.3, 0.55, 0.15 ) );
      if ( lum > fcBest ) { fcBest = lum; fcSunW = normalize( ( vec4( directionalLights[ i ].direction, 0.0 ) * viewMatrix ).xyz ); }
    }
  }
  #endif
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
reflectedLight.directDiffuse *= mix( 1.0, fcAO, 0.6 ) * fcShade;
reflectedLight.directSpecular *= fcShade;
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
