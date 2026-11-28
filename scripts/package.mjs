import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {crc32, deflateRawSync} from "node:zlib";
import {extensionFiles, manifest} from "./files.mjs";

const files = [];
const index = [];
let offset = 0;
let indexSize = 0;
for (const path of extensionFiles.sort()) {
  const name = Buffer.from(path);
  const original = readFileSync(path);
  const compressed = deflateRawSync(original);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(33, 12);
  local.writeUInt32LE(crc32(original), 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(original.length, 22);
  local.writeUInt16LE(name.length, 26);
  files.push(local, name, compressed);

  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  local.copy(entry, 6, 4, 28);
  entry.writeUInt32LE(offset, 42);
  index.push(entry, name);
  offset += local.length + name.length + compressed.length;
  indexSize += entry.length + name.length;
}

const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(extensionFiles.length, 8);
end.writeUInt16LE(extensionFiles.length, 10);
end.writeUInt32LE(indexSize, 12);
end.writeUInt32LE(offset, 16);
mkdirSync("dist", {recursive: true});
const output = "dist/nexytab-" + manifest.version + ".zip";
writeFileSync(output, Buffer.concat([...files, ...index, end]));
console.log(output);
