export function mountSoundSettings(audio) {
  const panel = document.createElement('details');
  panel.className = 'sound-settings';
  const summary = document.createElement('summary');
  summary.textContent = 'Sound';
  panel.append(summary);
  const mute = document.createElement('button');
  mute.type = 'button';
  mute.textContent = 'Mute (M)';
  panel.append(mute);
  const refresh = () => mute.setAttribute('aria-pressed', String(audio.getSettings().muted));
  mute.addEventListener('click', () => { audio.toggleMute(); refresh(); });
  const labels = { master: 'Master', sfx: 'Effects', vehicles: 'Vehicles', weapons: 'Weapons',
    ambience: 'Ambience', ui: 'Interface', voice: 'Voices', radio: 'Radio' };
  const { levels } = audio.getSettings();
  for (const [bus, name] of Object.entries(labels)) {
    const label = document.createElement('label');
    label.textContent = name;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '.01';
    input.value = levels[bus];
    input.addEventListener('input', () => audio.setVolume(bus, input.valueAsNumber));
    label.append(input);
    panel.append(label);
  }
  document.querySelector('#entry').prepend(panel);
  refresh();
  return { panel, refresh, dispose: () => panel.remove() };
}
