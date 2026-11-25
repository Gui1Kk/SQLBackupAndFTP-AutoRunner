import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

if (process.platform !== 'win32') {
  console.log('SKIP: o agente requer o Windows PowerShell.');
  process.exit(0);
}

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
server.on('connection', (socket) => {
  setTimeout(() => {
    if (socket.readyState !== socket.OPEN) return;
    socket.send('{"type":', { fin: false });
    setTimeout(() => {
      if (socket.readyState === socket.OPEN) socket.send('"welcome"}');
    }, 1000);
  }, 1700);
});

const program = [
  "$ErrorActionPreference='Stop'",
  'Import-Module $env:AUTORUNNER_QA_AGENT_MODULE -DisableNameChecking',
  '$socket = New-Object Net.WebSockets.ClientWebSocket',
  '$receive = New-AgentReceiveState',
  `
  try {
      $socket.ConnectAsync([uri]$env:AUTORUNNER_QA_WS_URL,[Threading.CancellationToken]::None).GetAwaiter().GetResult() | Out-Null
      if ($null -ne (Receive-AgentEnvelope $socket $receive 750) -or $socket.State -ne 'Open') {
          throw 'O WebSocket precisa permanecer aberto durante a espera sem mensagens.'
      }
      $message = $null
      for ($i = 0; $i -lt 6 -and -not $message; $i++) {
          $message = Receive-AgentEnvelope $socket $receive 750
      }
      if ($message.type -ne 'welcome' -or $socket.State -ne 'Open') {
          throw 'O agente precisa completar o recebimento entre ciclos de espera.'
      }
      'PASS: espera ociosa e mensagem fragmentada sem abortar o WebSocket.'
  } finally {
      $socket.Dispose()
      $receive.Stream.Dispose()
  }
  `,
].join('; ');

try {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', program], {
    env: {
      ...process.env,
      AUTORUNNER_QA_AGENT_MODULE: fileURLToPath(new URL('../agent/remote-control/AutoRunner.RemoteAgent.psm1', import.meta.url)),
      AUTORUNNER_QA_WS_URL: 'ws://127.0.0.1:' + server.address().port,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
    timeout: 20000,
  });
  const [exitCode] = await once(child, 'exit');
  if (exitCode !== 0) process.exitCode = 1;
} finally {
  for (const socket of server.clients) socket.terminate();
  server.close();
}
