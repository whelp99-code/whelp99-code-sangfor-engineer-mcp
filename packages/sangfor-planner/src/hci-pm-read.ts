import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';

const MAX_BYTES = 256 * 1024;
const FILE_NAME = 'snapshot.json';

export type HciPmRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'untrusted' };

function refused(): HciPmRead {
  return { ok: false, reason: 'untrusted' };
}

export function readHciPmSnapshotFile(directory: string): HciPmRead {
  if (!directory.startsWith('/') || directory.includes('\0') || directory.split('/').includes('..')) {
    return refused();
  }
  const noFollow = constants.O_NOFOLLOW;
  const nonBlock = constants.O_NONBLOCK;
  if (typeof noFollow !== 'number' || typeof nonBlock !== 'number') return refused();
  const parts = directory.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part !== part.trim() || part === '.')) return refused();
  let current = '';
  try {
    for (const part of parts) {
      current += `/${part}`;
      const listed = lstatSync(current);
      if (listed.isSymbolicLink() || !listed.isDirectory()) return refused();
    }
  } catch {
    return refused();
  }
  const filePath = `${directory.replace(/\/+$/u, '')}/${FILE_NAME}`;
  let fd: number | undefined;
  try {
    const listed = lstatSync(filePath);
    if (listed.isSymbolicLink() || !listed.isFile() || listed.size > MAX_BYTES || listed.size < 0) return refused();
    fd = openSync(filePath, constants.O_RDONLY | noFollow | nonBlock);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size !== listed.size || opened.ino !== listed.ino || opened.dev !== listed.dev || opened.size > MAX_BYTES) {
      return refused();
    }
    const buf = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const read = readSync(fd, buf, offset, opened.size - offset, offset);
      if (read <= 0) return refused();
      offset += read;
      if (offset > MAX_BYTES) return refused();
    }
    if (offset !== opened.size) return refused();
    return { ok: true, text: buf.toString('utf8') };
  } catch {
    return refused();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
