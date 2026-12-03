import * as THREE from 'three';

const TAU = Math.PI * 2;
const wrap = hour => ((hour % 24) + 24) % 24;
const skies = ['#14213e', '#e59771', '#a8c9df', '#687481'].map(color => new THREE.Color(color));
const sunlight = ['#ffd4a1', '#fff0d6'].map(color => new THREE.Color(color));
const smooth = THREE.MathUtils.smoothstep;

export function createTimeWeather({ scene, renderer, hemisphere, sun, params, now }) {
  const daySeconds = Number(params.get('daySeconds'));
  let dayLength = daySeconds > 0 && Number.isFinite(daySeconds) ? daySeconds : 1440;
  let hour = params.has('hour') && Number.isFinite(Number(params.get('hour'))) ? wrap(Number(params.get('hour'))) : 12;
  let weather = 'clear';
  let cloud = 0;
  let rain = 0;
  let last = now;
  let litHour;
  const direction = new THREE.Vector3();
  const moon = new THREE.DirectionalLight('#a5bdff');
  const ambient = new THREE.AmbientLight('#a6b6d5');
  scene.add(moon, moon.target, ambient);
  const clock = document.createElement('time');
  clock.setAttribute('aria-label', 'City time');
  clock.style.cssText = 'position:absolute;top:12px;right:16px;color:white;text-shadow:0 1px 3px black;pointer-events:none;z-index:1';
  renderer.domElement.parentElement.append(clock);
  const streakGeometry = new THREE.PlaneGeometry(0.026, 0.52);
  const streakMaterial = new THREE.MeshBasicMaterial({ color: '#b4cfe7', transparent: true, depthWrite: false, opacity: 0.5 });
  const streaks = new THREE.InstancedMesh(streakGeometry, streakMaterial, 700);
  streaks.frustumCulled = false;
  streaks.visible = false;
  streaks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(streaks);
  const splashGeometry = new THREE.RingGeometry(0.7, 1, 6);
  const splashMaterial = new THREE.MeshBasicMaterial({ color: '#b4cfe7', transparent: true, depthWrite: false, opacity: 0 });
  const splashes = new THREE.InstancedMesh(splashGeometry, splashMaterial, 80);
  splashes.frustumCulled = false;
  splashes.visible = false;
  splashes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(splashes);
  const drops = Array.from({ length: 700 }, () => [Math.random(), Math.random(), Math.random()]);
  const transform = new THREE.Object3D();
  const updateClock = () => {
    const minutes = Math.floor(hour * 60);
    const label = [Math.floor(minutes / 60), minutes % 60].map(value => String(value).padStart(2, '0')).join(':');
    if (clock.textContent !== label) clock.textContent = label;
  };

  function setWeather(value) {
    if (['clear', 'overcast', 'rain'].includes(value)) weather = value;
  }
  setWeather(params.get('weather'));

  return {
    direction,
    get density() { return 0.62 + 0.38 * smooth(Math.sin((hour - 6) / 24 * TAU), -0.55, 0.52); },
    get lampsOn() { return Math.sin((hour - 6) / 24 * TAU) < 0.16 || rain > 0.15; },
    get rain() { return rain; },
    get animating() {
      const elevation = Math.sin((hour - 6) / 24 * TAU);
      return rain > 0.002 || weather === 'rain' ||
        Math.abs(Number(weather !== 'clear') - cloud) > 0.003 ||
        dayLength < 240 || Math.abs(elevation) < 0.42 && dayLength < 3600;
    },
    get lightingChanged() {
      const hours = Math.abs(hour - (litHour ?? hour));
      return Math.min(hours, 24 - hours) >= 0.025;
    },
    get dark() { return 1 - smooth(direction.y, -0.10, 0.18); },
    get hour() { return hour; },
    get weather() { return weather; },
    get daySeconds() { return dayLength; },
    setDaySeconds(value) { if (Number.isFinite(value) && value > 0) dayLength = value; },
    setWeather,
    setHour(value) { if (Number.isFinite(value)) hour = wrap(value); },
    tick(time) {
      const dt = Math.max(0, (time - last) / 1000);
      last = time;
      hour = wrap(hour + 24 * dt / dayLength);
      const blend = 1 - Math.exp(-dt / 4);
      cloud += (Number(weather !== 'clear') - cloud) * blend;
      rain += (Number(weather === 'rain') - rain) * blend;
      updateClock();
    },
    light(camera, tier) {
      litHour = hour;
      const angle = (hour - 6) / 24 * TAU;
      direction.set(Math.cos(angle), Math.sin(angle), -0.39).normalize();
      const daylight = smooth(direction.y, -0.18, 0.24);
      const twilight = 1 - smooth(Math.abs(direction.y), 0.04, 0.42);
      scene.background.copy(skies[0]).lerp(skies[1], twilight * daylight).lerp(skies[2], daylight * (1 - twilight)).lerp(skies[3], cloud * (0.25 + 0.55 * daylight));
      scene.fog.color.copy(scene.background);
      sun.color.copy(sunlight[0]).lerp(sunlight[1], smooth(direction.y, 0, 0.55));
      sun.intensity = 2.5 * smooth(direction.y, -0.02, 0.42) * (1 - cloud * 0.78);
      moon.intensity = (1 - daylight) * (0.53 - cloud * 0.29);
      moon.position.copy(direction).multiplyScalar(-60);
      ambient.intensity = 0.15 - daylight * 0.12;
      hemisphere.intensity = 0.42 + daylight * (1.73 - cloud * 0.57);
      renderer.toneMappingExposure = 0.92 + daylight * 0.20;
      streaks.count = Math.round(({ HIGH: 700, MEDIUM: 360, LOW: 170, MINIMAL: 65 }[tier] ?? 65) * rain);
      streaks.visible = streaks.count > 0;
      splashes.visible = tier === 'HIGH' && rain > 0.02;
      if (!streaks.visible) return;
      transform.quaternion.copy(camera.quaternion);
      transform.rotateZ(0.11);
      transform.scale.setScalar(1);
      for (let i = 0; i < streaks.count; i++) {
        const [x, y, z] = drops[i];
        const fall = ((y - last * 0.0009) % 1 + 1) % 1;
        transform.position.set(camera.position.x + (x - 0.5) * 28 + fall, camera.position.y + fall * 18 - 9, camera.position.z + (z - 0.5) * 28);
        transform.updateMatrix();
        streaks.setMatrixAt(i, transform.matrix);
      }
      streaks.instanceMatrix.needsUpdate = true;
      if (splashes.visible) {
        splashMaterial.opacity = 0.25 * rain;
        transform.rotation.set(-Math.PI / 2, 0, 0);
        const tileX = Math.floor(camera.position.x / 16) * 16;
        const tileZ = Math.floor(camera.position.z / 16) * 16;
        for (let i = 0; i < splashes.count; i++) {
          const [x, phase, z] = drops[i];
          const age = (phase + last * 0.0016) % 1;
          transform.position.set(tileX + (x - 0.5) * 36, 0.017, tileZ + (z - 0.5) * 36);
          transform.scale.setScalar(age < 0.72 ? 0 : (age - 0.72) * 0.46);
          transform.updateMatrix();
          splashes.setMatrixAt(i, transform.matrix);
        }
        splashes.instanceMatrix.needsUpdate = true;
      }
    },
    dispose() {
      ambient.removeFromParent();
      moon.removeFromParent();
      moon.target.removeFromParent();
      splashes.removeFromParent();
      splashes.dispose();
      splashGeometry.dispose();
      splashMaterial.dispose();
      streaks.removeFromParent();
      streaks.dispose();
      streakGeometry.dispose();
      streakMaterial.dispose();
      clock.remove();
    },
  };
}
