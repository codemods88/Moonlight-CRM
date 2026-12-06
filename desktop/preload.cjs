const { contextBridge, ipcRenderer } = require("electron");

// Only named, validated operations cross the bridge. The renderer never sees
// ipcRenderer, Node globals or the application's local secrets.
contextBridge.exposeInMainWorld("desktop", {
  appInfo: () => ipcRenderer.invoke("desktop:info"),
});
