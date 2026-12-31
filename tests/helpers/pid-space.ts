import { readlinkSync } from 'node:fs';

/**
 * The process id space that a project lock records on this system: `pid:[…]` on Linux, empty where
 * there is none. A lock that a test plants for a run of this machine needs it, or Linux takes it for
 * the lock of another host.
 */
export function pidSpace(): string {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return '';
  }
}
