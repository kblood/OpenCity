// R6 target B: the same page as target A, inside Electron's bundled Chromium. Same window size, same flags as the
// headed Chrome run (no occlusion throttling), no devtools, no preload: the cheapest honest Electron shell.
const { app, BrowserWindow } = require('electron');

const url = process.argv.find(arg => arg.startsWith('--r6-url='))?.slice('--r6-url='.length);
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1280, height: 720, useContentSize: true, show: true, autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true } });
  win.setMenu(null);
  win.loadURL(url);
});
app.on('window-all-closed', () => app.quit());
