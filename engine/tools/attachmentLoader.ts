import type { AttachmentItem, ChatGroup } from '../../shared/protocol.js';
import { decodeText, readSandboxBytes } from './fsSandbox.js';

export type LoadedAttachment = { type: 'text'; text: string } |
  { type: 'image_url'; image_url: { url: string } };

const imageTypes = new Map<string, (bytes: Buffer) => boolean>([
  ['image/png', bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))],
  ['image/jpeg', bytes => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))],
  ['image/gif', bytes => /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))],
  ['image/webp', bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'],
]);

export function loadAttachment(group: ChatGroup, attachment: AttachmentItem): LoadedAttachment {
  if (!attachment.isImage) {
    const bytes = readSandboxBytes(group, attachment.localPath, 256 * 1024);
    return { type: 'text', text: `Attachment: ${attachment.name}\n${decodeText(bytes)}` };
  }
  const mime = attachment.mimeType.toLowerCase();
  const bytes = readSandboxBytes(group, attachment.localPath, 8 * 1024 * 1024);
  if (!imageTypes.get(mime)?.(bytes)) throw new Error('Unsupported or mismatched image type.');
  return { type: 'image_url', image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` } };
}
