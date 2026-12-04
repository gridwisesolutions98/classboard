import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 9000;
const sessions = new Map();
const maxSessions = 100;
const sessionLifetime = 6 * 60 * 60 * 1000;
const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
const shapeTools = new Set(['line', 'arrow', 'rect', 'circle', 'triangle', 'ruler']);
const rulerModes = new Set(['straight', 'protractor', 'square45', 'triangle30']);
const labKinds = new Set([
  'cartRamp', 'pendulum', 'springScale', 'circuit', 'magnet', 'thermometer', 'stopwatch', 'balance',
  'beaker', 'testTube', 'flask', 'cylinder', 'pipette', 'goggles',
  'sinGraph', 'cosGraph', 'tanGraph', 'unitCircle', 'piCircle', 'diameter', 'radius', 'radian', 'squareRoot', 'powers', 'quadratic',
  'microscope', 'plantCell', 'animalCell', 'dnaModel', 'photosynthesis', 'sun', 'mineral', 'plant', 'waterDrop', 'soil',
  'desktop', 'keyboard', 'tablet', 'printer',
  'switch', 'hub', 'router', 'bridge', 'repeater', 'laptop', 'osiModel', 'tcpIpModel', 'topologyBus', 'topologyMesh', 'topologyRing', 'topologyStar', 'pc', 'internet', 'fiberOptic', 'copperCable', 'coaxialCable', 'wirelessLink',
  'robot', 'sensor', 'printer3d', 'solarPanel', 'logicYes', 'logicNot', 'logicAnd', 'logicOr', 'logicXor', 'logicNand', 'logicNor', 'logicXnor',
  'dataTable', 'primaryKey', 'relation', 'schema'
]);
const objectKinds = new Set(['cube', 'sphere', 'cylinder', 'cone', 'pyramid', 'prism', 'atom', 'molecule', 'cell', 'dna']);

const json = (response, status, value, origin) => {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {})
  });
  response.end(JSON.stringify(value));
};

const allowedOrigin = (origin, request) => {
  if (!origin || origin === 'null' || origin === 'file://' || origin === `http://${request.headers.host}`) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
};

const privateAddress = (address) =>
  /^10\./.test(address) ||
  /^192\.168\./.test(address) ||
  /^172\.(1[6-9]|2\d|3[01])\./.test(address);

const getLanAddress = () => {
  const candidates = Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry && (entry.family === 'IPv4' || entry.family === 4) && !entry.internal)
    .map((entry) => entry.address)
    .filter((address) => !address.startsWith('169.254.'));
  return candidates.find(privateAddress) || candidates[0] || null;
};

const findSession = (id, token) => {
  const session = sessions.get(id);
  if (!session || typeof token !== 'string') return null;
  const expected = Buffer.from(session.token);
  const supplied = Buffer.from(token);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  session.lastActivity = Date.now();
  return session;
};

const send = (socket, message) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

const broadcastStatus = (session) => {
  const status = {
    type: 'status',
    teacherConnected: session.teacher?.readyState === WebSocket.OPEN,
    tabletConnected: session.tablet?.readyState === WebSocket.OPEN
  };
  send(session.teacher, status);
  send(session.tablet, status);
};

const readBody = async (request, limit = 4096) => {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw new Error('Request body is too large');
  }
  return body ? JSON.parse(body) : {};
};

const serveFile = async (response, filename) => {
  try {
    const content = await readFile(join(root, filename));
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(content);
  } catch (error) {
    console.error(`Could not serve ${filename}:`, error);
    response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('The requested page could not be loaded.');
  }
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const origin = request.headers.origin;
  const isApi = url.pathname.startsWith('/api/');

  if (isApi && !allowedOrigin(origin, request)) {
    json(response, 403, { error: 'This origin is not allowed.' });
    return;
  }

  if (isApi && origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  if (isApi && request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return;
  }

  if (url.pathname === '/api/sessions' && request.method === 'POST') {
    if (sessions.size >= maxSessions) {
      json(response, 503, { error: 'Too many active pairing sessions. Try again shortly.' }, origin);
      return;
    }
    const address = getLanAddress();
    if (!address) {
      json(response, 503, { error: 'No active Wi-Fi or LAN IPv4 address was found.' }, origin);
      return;
    }
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const tabletUrl = `http://${address}:${port}/tablet?session=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`;
    let qrDataUrl;
    try {
      qrDataUrl = await QRCode.toDataURL(tabletUrl, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 280
      });
    } catch (error) {
      console.error('Could not generate the tablet pairing QR code:', error);
      json(response, 500, { error: 'Could not generate a pairing QR code.' }, origin);
      return;
    }
    const session = {
      id,
      token,
      teacher: null,
      tablet: null,
      viewBoxHeight: 750,
      lastActivity: Date.now()
    };
    sessions.set(id, session);
    json(response, 201, { sessionId: id, token, tabletUrl, qrDataUrl }, origin);
    return;
  }

  const closeMatch = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]+)\/close$/i);
  if (closeMatch && request.method === 'POST') {
    let body;
    try {
      body = await readBody(request);
    } catch (error) {
      json(response, 400, { error: 'Invalid disconnect request.' }, origin);
      return;
    }
    const session = findSession(closeMatch[1], body.token);
    if (!session) {
      json(response, 404, { error: 'This pairing session is no longer available.' }, origin);
      return;
    }
    sessions.delete(session.id);
    send(session.tablet, { type: 'session-ended' });
    send(session.teacher, { type: 'session-ended' });
    for (const socket of [session.teacher, session.tablet]) {
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Session disconnected');
    }
    json(response, 200, { disconnected: true }, origin);
    return;
  }

  if (url.pathname === '/tablet' || url.pathname === '/tablet.html') {
    const session = findSession(url.searchParams.get('session'), url.searchParams.get('token'));
    if (!session) {
      response.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link expired</title><p>This tablet link has expired. Create a new QR code from the whiteboard.</p>');
      return;
    }
    await serveFile(response, 'tablet.html');
    return;
  }

  if (request.method === 'GET' && ['/', '/index.html'].includes(url.pathname)) {
    await serveFile(response, 'index.html');
    return;
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Not found');
});

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const session = findSession(url.searchParams.get('session'), url.searchParams.get('token'));
  const role = url.searchParams.get('role');
  const originAccepted = allowedOrigin(request.headers.origin, request);
  if (url.pathname !== '/ws' || !originAccepted || !session || !['teacher', 'tablet'].includes(role)) {
    console.warn(`Rejected tablet WebSocket: path=${url.pathname}, origin=${request.headers.origin || '<missing>'}, session=${Boolean(session)}, role=${role}`);
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  sockets.handleUpgrade(request, socket, head, (webSocket) => {
    const key = role;
    const previous = session[key];
    if (previous?.readyState === WebSocket.OPEN) previous.close(4001, 'Reconnected');
    session[key] = webSocket;
    session.lastActivity = Date.now();
    send(webSocket, { type: 'joined', role, viewBoxHeight: session.viewBoxHeight });
    broadcastStatus(session);

    webSocket.on('message', (raw) => {
      session.lastActivity = Date.now();
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        webSocket.close(1007, 'Invalid message');
        return;
      }

      if (role === 'teacher' && message.type === 'board-settings') {
        const height = Number(message.viewBoxHeight);
        if (!Number.isFinite(height) || height < 300 || height > 12000) {
          webSocket.close(1008, 'Invalid board settings');
          return;
        }
        session.viewBoxHeight = height;
        send(session.tablet, { type: 'board-settings', viewBoxHeight: height });
        return;
      }

      if (role !== 'tablet') return;
      if (message.type === 'stroke-end' || message.type === 'shape-end') {
        send(session.teacher, { type: 'stroke-end' });
        return;
      }
      if (message.type === 'board-command') {
        const x = Number(message.x);
        const y = Number(message.y);
        if (message.action === 'history' && ['undo', 'redo'].includes(message.direction)) {
          send(session.teacher, { type: 'board-command', action: 'history', direction: message.direction });
          return;
        }
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          webSocket.close(1008, 'Invalid board command position');
          return;
        }
        const position = {
          x: Math.max(0, Math.min(1200, x)),
          y: Math.max(0, Math.min(session.viewBoxHeight, y))
        };
        let command;
        if (message.action === 'insert-table') {
          const rows = Number(message.rows);
          const columns = Number(message.columns);
          if (!Number.isInteger(rows) || rows < 1 || rows > 12 || !Number.isInteger(columns) || columns < 1 || columns > 12) {
            webSocket.close(1008, 'Invalid table dimensions');
            return;
          }
          command = { type: 'board-command', action: message.action, rows, columns, ...position };
        } else if (message.action === 'insert-text') {
          if (typeof message.text !== 'string' || !message.text.trim() || message.text.length > 2000) {
            webSocket.close(1008, 'Invalid text content');
            return;
          }
          command = {
            type: 'board-command',
            action: message.action,
            text: message.text,
            color: /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#14213d',
            ...position
          };
        } else if (message.action === 'insert-symbol') {
          if (!['symbol', 'chemistry-symbol'].includes(message.kind) || typeof message.symbol !== 'string' || !message.symbol.trim() || message.symbol.length > 64) {
            webSocket.close(1008, 'Invalid symbol');
            return;
          }
          command = {
            type: 'board-command',
            action: message.action,
            kind: message.kind,
            symbol: message.symbol,
            color: /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#2563eb',
            ...position
          };
        } else if (message.action === 'insert-lab' && labKinds.has(message.kind)) {
          command = { type: 'board-command', action: message.action, kind: message.kind, ...position };
        } else if (message.action === 'insert-3d' && objectKinds.has(message.kind)) {
          command = { type: 'board-command', action: message.action, kind: message.kind, ...position };
        } else {
          webSocket.close(1008, 'Unsupported board command');
          return;
        }
        send(session.teacher, command);
        return;
      }
      if (!['stroke-begin', 'stroke-point', 'shape-begin', 'shape-point'].includes(message.type)) return;
      const x = Number(message.x);
      const y = Number(message.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        webSocket.close(1008, 'Invalid drawing point');
        return;
      }
      const event = {
        type: message.type,
        x: Math.max(0, Math.min(1200, x)),
        y: Math.max(0, Math.min(session.viewBoxHeight, y))
      };
      if (message.type === 'stroke-begin' || message.type === 'shape-begin') {
        if (message.type === 'shape-begin') {
          if (!shapeTools.has(message.tool) || !rulerModes.has(message.rulerMode || 'straight')) {
            webSocket.close(1008, 'Unsupported shape tool');
            return;
          }
          event.tool = message.tool;
          event.rulerMode = message.rulerMode || 'straight';
          event.color = /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#2563eb';
          event.width = Math.max(1, Math.min(80, Number(message.width) || 4));
          send(session.teacher, event);
          return;
        }
        if (!['pen', 'highlighter', 'eraser'].includes(message.tool)) {
          webSocket.close(1008, 'Unsupported drawing tool');
          return;
        }
        event.tool = message.tool;
        event.color = /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#2563eb';
        event.width = Math.max(1, Math.min(80, Number(message.width) || 4));
      }
      send(session.teacher, event);
    });

    webSocket.on('close', () => {
      if (role === 'tablet') send(session.teacher, { type: 'stroke-end' });
      if (session[key] === webSocket) session[key] = null;
      session.lastActivity = Date.now();
      broadcastStatus(session);
    });
    webSocket.on('error', (error) => console.error(`Tablet pairing socket error (${role}):`, error.message));
  });
});

setInterval(() => {
  const expiredAt = Date.now() - sessionLifetime;
  for (const [id, session] of sessions) {
    if (session.lastActivity < expiredAt) {
      sessions.delete(id);
      send(session.teacher, { type: 'session-ended' });
      send(session.tablet, { type: 'session-ended' });
      for (const socket of [session.teacher, session.tablet]) {
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Session expired');
      }
    }
  }
}, 60_000).unref();

server.listen(port, '0.0.0.0', () => {
  console.log(`Classboard pairing service listening on port ${port}.`);
  console.log(`Open http://127.0.0.1:${port}/index.html on this computer.`);
  const address = getLanAddress();
  if (address) console.log(`Connect an iPad on the same Wi-Fi using http://${address}:${port}/tablet`);
});

server.on('error', (error) => {
  console.error(`Could not start the pairing service on port ${port}:`, error.message);
  process.exitCode = 1;
});
