import { buildRestApp } from '../services/ms-a-rest/src/app.ts';

let appPromise;
function getApp() {
  if (!appPromise) {
    appPromise = buildRestApp().catch((error) => {
      appPromise = undefined;
      throw error;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  const app = await getApp();
  await new Promise<void>((resolve) => {
    if (res.writableEnded || res.destroyed) {
      resolve();
      return;
    }
    const done = () => {
      res.off('finish', done);
      res.off('close', done);
      resolve();
    };
    res.once('finish', done);
    res.once('close', done);
    app.server.emit('request', req, res);
  });
}
