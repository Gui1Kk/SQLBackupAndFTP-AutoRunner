import server from '../services/ms-c-realtime/src/server.ts';

export default function handler(req: any, res: any) {
  server.emit('request', req, res);
}
