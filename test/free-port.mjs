// A port nobody is using, chosen by the system: two test runs at once never talk to each other's servers.
import net from 'node:net';
export const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
