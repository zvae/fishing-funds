import type { App, WebContents } from 'electron';

export function restartApplication({
  app,
  contents,
  development,
}: {
  app: Pick<App, 'relaunch' | 'exit'>;
  contents: Pick<WebContents, 'reload' | 'isDestroyed'>;
  development: boolean;
}) {
  if (development) {
    // electron-vite exits with its Electron child. Reload the renderer so its
    // initialization reads the imported configuration while Vite stays alive.
    setImmediate(() => {
      if (!contents.isDestroyed()) contents.reload();
    });
    return;
  }

  app.relaunch();
  app.exit(0);
}
