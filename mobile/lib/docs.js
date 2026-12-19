// 把上传的文档变成纯文本：Word（.docx）、TXT、Markdown。对应 Python 版 chuanting/docs.py。
// .docx 是 zip 包：自己解析 zip 目录，用浏览器自带的 DecompressionStream 解压 word/document.xml，不引入第三方库。

export class UnsupportedFile extends Error {}

export function markdownToText(md) {
  return md
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|_|`|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/^\s*([-*_]\s*){3,}$/gm, '')
    .replace(/^\|.*\|$/gm, (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).join(' ') + '.');
}

export function decodeText(bytes) {
  const u8 = new Uint8Array(bytes);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^﻿/, ''); } catch { /* 不是 UTF-8 */ }
  try { return new TextDecoder('gb18030').decode(u8); } catch { return new TextDecoder('latin1').decode(u8); }
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 从 zip 里取一个文件（读中央目录，支持存储和 deflate 两种压缩） */
export async function unzipEntry(buf, wanted) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new UnsupportedFile('这个 Word 文件打不开（不是有效的 .docx）。如果是老的 .doc，请在 Word 里另存为 .docx');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (name === wanted) {
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = u8.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return inflateRaw(data);
      throw new UnsupportedFile('这个 Word 文件的压缩方式不支持');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const unescapeXml = (s) => s.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|(lt|gt|quot|apos|amp));/gi,
  (m, hex, dec, name) => (name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : +dec)));

/** 按文档里的顺序取出每一段；表格一行算一段（格子之间用制表符隔开），文本框里的字接在所在段落后面。
 *  标签一层层套着（段落里有文本框，文本框里又有段落），所以逐个标签走，不能用一条正则切段落 */
export function docxBlocks(xml) {
  const top = { blocks: [] };
  const stack = [top]; // 正在里面的段落、行、格子
  const here = () => stack.at(-1);
  let skip = 0; // 文本框的旧格式副本（mc:Fallback）、已经删掉的字（w:del）
  const emit = (f, text) => f.blocks.push(text);
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w.-]*:)?([A-Za-z]+)((?:\s[^<>]*?)?)(\/?)>([^<]*)/g)) {
    const [, close, prefix = '', name, , selfClose, text] = m;
    if (name === 'Fallback' || (prefix === 'w:' && name === 'del')) { if (!selfClose) skip += close ? -1 : 1; continue; }
    if (skip || prefix !== 'w:') continue;
    const cur = here();
    if (name === 'p') {
      if (selfClose) continue;
      if (!close) stack.push({ type: 'p', buf: '', blocks: [] });
      else { stack.pop(); emit(here(), cur.buf); here().blocks.push(...cur.blocks); }
    } else if (name === 'tc' || name === 'tr') {
      if (selfClose) continue;
      if (!close) stack.push({ type: name, blocks: [], cells: [] });
      else {
        stack.pop();
        if (name === 'tc') { const c = cur.blocks.filter((b) => b.trim()); if (c.length) (here().cells || []).push(c); }
        else if (cur.cells.every((c) => c.length === 1 && !c[0].trim().includes('\n'))) emit(here(), cur.cells.map((c) => c[0].trim()).join('\t'));
        else here().blocks.push(...cur.cells.flat());
      }
    } else if (cur.type === 'p' && !close) {
      if (name === 't') cur.buf += text;
      else if (name === 'tab' && !/\sw:val=/.test(m[4])) cur.buf += '\t'; // 带 val 的是制表位设置，不是字
      else if (name === 'br' || name === 'cr') cur.buf += '\n';
      else if (name === 'noBreakHyphen') cur.buf += '-';
    }
  }
  return top.blocks.map(unescapeXml);
}

export async function docxToText(buf) {
  const parts = [];
  // 正文，再加脚注、尾注（课文的生词注释常写在那里）
  for (const name of ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml']) {
    const xml = await unzipEntry(buf, name);
    if (xml) parts.push(...docxBlocks(new TextDecoder().decode(xml)));
    else if (name === 'word/document.xml') throw new UnsupportedFile('这个 Word 文件里没有正文');
  }
  return parts.filter((p) => p.trim()).join('\n\n');
}

export async function toText(filename, buf) {
  const ext = (filename.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (ext === '.docx') return docxToText(buf);
  if (ext === '.md' || ext === '.markdown') return markdownToText(decodeText(buf));
  if (ext === '.txt' || ext === '.text' || ext === '') return decodeText(buf);
  if (ext === '.doc') throw new UnsupportedFile('老的 .doc 格式不支持，请在 Word 里另存为 .docx');
  throw new UnsupportedFile(`暂不支持 ${ext} 文件，目前支持 Word（.docx）、TXT、Markdown`);
}
