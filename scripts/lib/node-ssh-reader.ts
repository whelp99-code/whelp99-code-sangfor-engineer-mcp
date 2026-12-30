import { execFile } from 'node:child_process';
import { NODE_READ_COMMANDS, type NodeReader } from '../../packages/sangfor-daily-check/src/index.js';

export interface NodeSshAccess {
  readonly identityFile: string;
  readonly knownHostsFile: string;
  readonly nodes: readonly { readonly id: string; readonly host: string }[];
}

/** Runs only NODE_READ_COMMANDS, with the check key alone and a pinned host key. HCI's sshd accepts root only. */
export function nodeSshReader(access: NodeSshAccess): NodeReader {
  const hosts = new Map(access.nodes.map((node) => [node.id, node.host]));
  return {
    read: (node, surface) => new Promise((resolve, reject) => {
      const host = hosts.get(node);
      if (!host) return reject(new Error('NODE_UNKNOWN'));
      const options = [
        'BatchMode=yes', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${access.knownHostsFile}`,
        'GlobalKnownHostsFile=/dev/null', 'IdentitiesOnly=yes', 'IdentityAgent=none', 'ControlPath=none', 'ConnectTimeout=10',
      ].flatMap((option) => ['-o', option]);
      const child = execFile('ssh',
        ['-F', 'none', '-T', ...options, '-i', access.identityFile, '-l', 'root', '--', host, NODE_READ_COMMANDS[surface]],
        { timeout: 90_000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: process.env.HOME } },
        (error, stdout) => {
          // Other exit codes are the remote pipeline's, e.g. grep finding no ECC line; the parsers judge that output.
          if (error && (typeof error.code !== 'number' || error.code === 255)) reject(new Error('NODE_UNREACHABLE'));
          else resolve(stdout);
        });
      child.stdin?.end();
    }),
  };
}
