(() => {
  const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
  const latin1Decoder = new TextDecoder("latin1");

  function concatUint8Arrays(chunks) {
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  async function decompressBytes(bytes, format) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("DecompressionStream is unavailable in this browser.");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    const reader = stream.getReader();
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    return concatUint8Arrays(chunks);
  }

  async function tryInflate(bytes) {
    for (const format of ["deflate", "deflate-raw"]) {
      try {
        return await decompressBytes(bytes, format);
      } catch {
        // Try next compression format.
      }
    }
    return null;
  }

  function readUint16LE(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }

  function readUint32LE(bytes, offset) {
    return (
      (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>>
      0
    );
  }

  function findZipCentralDirectory(bytes) {
    const minOffset = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
      if (
        bytes[i] === 0x50 &&
        bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 &&
        bytes[i + 3] === 0x06
      ) {
        return {
          totalEntries: readUint16LE(bytes, i + 10),
          centralDirSize: readUint32LE(bytes, i + 12),
          centralDirOffset: readUint32LE(bytes, i + 16)
        };
      }
    }
    return null;
  }

  async function unzipEntries(bytes) {
    const eocd = findZipCentralDirectory(bytes);
    if (!eocd) {
      throw new Error("Invalid DOCX/ZIP archive: central directory not found.");
    }

    const entries = new Map();
    let offset = eocd.centralDirOffset;
    const end = Math.min(bytes.length, eocd.centralDirOffset + eocd.centralDirSize);

    while (offset + 46 <= end) {
      if (readUint32LE(bytes, offset) !== 0x02014b50) break;
      const compressionMethod = readUint16LE(bytes, offset + 10);
      const compressedSize = readUint32LE(bytes, offset + 20);
      const fileNameLen = readUint16LE(bytes, offset + 28);
      const extraLen = readUint16LE(bytes, offset + 30);
      const commentLen = readUint16LE(bytes, offset + 32);
      const localHeaderOffset = readUint32LE(bytes, offset + 42);

      const fileName = utf8Decoder.decode(bytes.subarray(offset + 46, offset + 46 + fileNameLen));
      offset += 46 + fileNameLen + extraLen + commentLen;

      if (fileName.endsWith("/")) continue;
      if (localHeaderOffset + 30 > bytes.length) continue;
      if (readUint32LE(bytes, localHeaderOffset) !== 0x04034b50) continue;

      const localNameLen = readUint16LE(bytes, localHeaderOffset + 26);
      const localExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = Math.min(bytes.length, dataStart + compressedSize);
      const rawSlice = bytes.subarray(dataStart, dataEnd);

      entries.set(fileName, {
        compressionMethod,
        async readText() {
          if (compressionMethod === 0) return utf8Decoder.decode(rawSlice);
          if (compressionMethod === 8) {
            const inflated = await decompressBytes(rawSlice, "deflate-raw");
            return utf8Decoder.decode(inflated);
          }
          throw new Error(`Unsupported ZIP compression method ${compressionMethod}`);
        }
      });
    }

    return entries;
  }

  function extractDocxXmlText(xmlText, relMap = new Map()) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) {
      return xmlText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }

    const lines = [];

    function collectInlineText(node, parts) {
      const local = node.localName;
      if (local === "t" || local === "delText" || local === "instrText") {
        if (local === "t") parts.push(node.textContent || "");
        return;
      }
      if (local === "tab") {
        parts.push(" ");
        return;
      }
      if (local === "br" || local === "cr") {
        parts.push("\n");
        return;
      }
      if (local === "hyperlink") {
        const inner = [];
        for (const child of node.childNodes) {
          if (child.nodeType === 1) collectInlineText(child, inner);
        }
        const linkText = inner.join("");
        parts.push(linkText);
        const relId = node.getAttribute("r:id") || node.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "id"
        );
        const target = relId ? relMap.get(relId) : "";
        if (target && /^https?:/i.test(target) && !linkText.includes(target)) {
          parts.push(` (${target})`);
        }
        return;
      }
      for (const child of node.childNodes) {
        if (child.nodeType === 1) collectInlineText(child, parts);
      }
    }

    function walkBlock(node) {
      const local = node.localName;
      if (local === "p") {
        const parts = [];
        const isBullet = Boolean(node.querySelector("numPr"));
        for (const child of node.childNodes) {
          if (child.nodeType === 1) collectInlineText(child, parts);
        }
        const line = parts.join("").replace(/[ \t]+/g, " ").trim();
        if (line) {
          lines.push(isBullet && !/^[-•*]/.test(line) ? `- ${line}` : line);
        }
        return;
      }
      if (local === "tr") {
        const cellTexts = [];
        for (const child of node.childNodes) {
          if (child.nodeType === 1 && child.localName === "tc") {
            const cellLines = [];
            for (const p of child.childNodes) {
              if (p.nodeType === 1 && p.localName === "p") {
                const parts = [];
                collectInlineText(p, parts);
                const t = parts.join("").replace(/[ \t]+/g, " ").trim();
                if (t) cellLines.push(t);
              }
            }
            if (cellLines.length) cellTexts.push(cellLines.join(" "));
          }
        }
        if (cellTexts.length) lines.push(cellTexts.join(" | "));
        return;
      }
      for (const child of node.childNodes) {
        if (child.nodeType === 1) walkBlock(child);
      }
    }

    walkBlock(doc.documentElement);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function parseDocxBuffer(bytes) {
    const entries = await unzipEntries(bytes);
    const docEntry = entries.get("word/document.xml");
    if (!docEntry) {
      throw new Error("Could not find word/document.xml inside DOCX file.");
    }

    const relMap = new Map();
    const relsEntry = entries.get("word/_rels/document.xml.rels");
    if (relsEntry) {
      const relsXml = await relsEntry.readText();
      const relsDoc = new DOMParser().parseFromString(relsXml, "application/xml");
      for (const rel of relsDoc.getElementsByTagName("Relationship")) {
        const id = rel.getAttribute("Id");
        const target = rel.getAttribute("Target");
        if (id && target) relMap.set(id, target);
      }
    }

    const sections = [];
    const headerKeys = [...entries.keys()]
      .filter((k) => /^word\/header\d*\.xml$/i.test(k))
      .sort();
    for (const key of headerKeys) {
      const txt = extractDocxXmlText(await entries.get(key).readText(), relMap);
      if (txt) sections.push(txt);
    }

    const bodyText = extractDocxXmlText(await docEntry.readText(), relMap);
    if (bodyText) sections.push(bodyText);

    const footerKeys = [...entries.keys()]
      .filter((k) => /^word\/footer\d*\.xml$/i.test(k))
      .sort();
    for (const key of footerKeys) {
      const txt = extractDocxXmlText(await entries.get(key).readText(), relMap);
      if (txt) sections.push(txt);
    }

    return sections.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function decodeUtf16BEHex(hex) {
    const clean = hex.replace(/\s+/g, "");
    if (!clean) return "";
    let out = "";
    for (let i = 0; i + 3 < clean.length; i += 4) {
      const code = parseInt(clean.slice(i, i + 4), 16);
      if (!Number.isNaN(code)) out += String.fromCharCode(code);
    }
    return out;
  }

  function parseToUnicodeCMap(cmapText) {
    const map = new Map();
    if (!cmapText || !cmapText.includes("begincmap")) return null;

    const charBlocks = cmapText.matchAll(/beginbfchar\s*([\s\S]*?)endbfchar/g);
    for (const block of charBlocks) {
      const pairs = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
      for (const pair of pairs) {
        const src = pair[1].toUpperCase();
        const dst = decodeUtf16BEHex(pair[2]);
        if (dst) map.set(src, dst);
      }
    }

    const rangeBlocks = cmapText.matchAll(/beginbfrange\s*([\s\S]*?)endbfrange/g);
    for (const block of rangeBlocks) {
      const lines = block[1].split(/\r?\n/);
      for (const line of lines) {
        const simple = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
        if (simple) {
          const start = parseInt(simple[1], 16);
          const end = parseInt(simple[2], 16);
          const hexWidth = simple[1].length;
          let dstStart = parseInt(simple[3], 16);
          for (let code = start; code <= end && code - start < 2048; code += 1) {
            const key = code.toString(16).toUpperCase().padStart(hexWidth, "0");
            map.set(key, String.fromCodePoint(dstStart));
            dstStart += 1;
          }
          continue;
        }
        const arrMatch = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([^\]]+)\]/);
        if (arrMatch) {
          const start = parseInt(arrMatch[1], 16);
          const hexWidth = arrMatch[1].length;
          const targets = [...arrMatch[3].matchAll(/<([0-9A-Fa-f]+)>/g)];
          for (let idx = 0; idx < targets.length; idx += 1) {
            const key = (start + idx).toString(16).toUpperCase().padStart(hexWidth, "0");
            const dst = decodeUtf16BEHex(targets[idx][1]);
            if (dst) map.set(key, dst);
          }
        }
      }
    }

    return map.size ? map : null;
  }

  function decodePdfLiteralString(raw) {
    let out = "";
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      i += 1;
      if (i >= raw.length) break;
      const next = raw[i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "\r") {
        if (raw[i + 1] === "\n") i += 1;
      } else if (next === "\n") {
        // Escaped newline continuation.
      } else if (/[0-7]/.test(next)) {
        let oct = next;
        if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
        if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += next;
      }
    }
    if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
      let u16 = "";
      for (let j = 2; j + 1 < out.length; j += 2) {
        u16 += String.fromCharCode((out.charCodeAt(j) << 8) | out.charCodeAt(j + 1));
      }
      return u16;
    }
    return out;
  }

  function decodePdfHexString(hex, cmaps) {
    const clean = hex.replace(/\s+/g, "").toUpperCase();
    if (!clean) return "";

    for (const cmap of cmaps) {
      const step = clean.length >= 4 && [...cmap.keys()][0]?.length === 4 ? 4 : 2;
      if (clean.length % step !== 0) continue;
      let mapped = "";
      let hits = 0;
      const total = clean.length / step;
      for (let i = 0; i < clean.length; i += step) {
        const token = clean.slice(i, i + step);
        const val = cmap.get(token);
        if (val !== undefined) {
          mapped += val;
          hits += 1;
        } else {
          const code = parseInt(token, 16);
          mapped += code >= 32 && code < 127 ? String.fromCharCode(code) : "";
        }
      }
      if (hits > 0 && hits >= total * 0.4) {
        return mapped;
      }
    }

    if (clean.startsWith("FEFF")) {
      return decodeUtf16BEHex(clean.slice(4));
    }

    let ascii = "";
    for (let i = 0; i + 1 < clean.length; i += 2) {
      const byte = parseInt(clean.slice(i, i + 2), 16);
      if (byte >= 32 || byte === 9 || byte === 10 || byte === 13) {
        ascii += String.fromCharCode(byte);
      }
    }
    return ascii;
  }

  function tokenizePdfContent(streamText) {
    const tokens = [];
    let i = 0;
    const len = streamText.length;

    while (i < len) {
      const ch = streamText[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "%") {
        while (i < len && streamText[i] !== "\n" && streamText[i] !== "\r") i += 1;
        continue;
      }
      if (ch === "(") {
        i += 1;
        let depth = 1;
        let buf = "";
        while (i < len && depth > 0) {
          const c = streamText[i];
          if (c === "\\") {
            buf += c;
            if (i + 1 < len) buf += streamText[++i];
          } else if (c === "(") {
            depth += 1;
            buf += c;
          } else if (c === ")") {
            depth -= 1;
            if (depth > 0) buf += c;
          } else {
            buf += c;
          }
          i += 1;
        }
        tokens.push({ type: "lit", value: buf });
        continue;
      }
      if (ch === "<") {
        if (streamText[i + 1] === "<") {
          tokens.push({ type: "op", value: "<<" });
          i += 2;
          continue;
        }
        i += 1;
        let hex = "";
        while (i < len && streamText[i] !== ">") {
          hex += streamText[i++];
        }
        i += 1;
        tokens.push({ type: "hex", value: hex });
        continue;
      }
      if (ch === ">") {
        if (streamText[i + 1] === ">") {
          tokens.push({ type: "op", value: ">>" });
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === "[" || ch === "]") {
        tokens.push({ type: "bracket", value: ch });
        i += 1;
        continue;
      }
      if (ch === "/") {
        let name = "/";
        i += 1;
        while (i < len && !/[\s<>\[\]()\/%]/.test(streamText[i])) {
          name += streamText[i++];
        }
        tokens.push({ type: "name", value: name });
        continue;
      }
      let word = "";
      while (i < len && !/[\s<>\[\]()\/%]/.test(streamText[i])) {
        word += streamText[i++];
      }
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
        tokens.push({ type: "num", value: parseFloat(word) });
      } else if (word) {
        tokens.push({ type: "op", value: word });
      }
    }
    return tokens;
  }

  function extractTextFromPdfContent(streamText, cmaps) {
    if (!/\bBT\b/.test(streamText) || !/(Tj|TJ|'|\")/.test(streamText)) {
      return "";
    }

    const tokens = tokenizePdfContent(streamText);
    const lines = [];
    let currentLine = "";
    let lastY = null;
    let currentY = 0;
    let inText = false;
    const operands = [];

    function flushLine() {
      const cleaned = currentLine.replace(/[ \t]+/g, " ").trim();
      if (cleaned) lines.push(cleaned);
      currentLine = "";
    }

    function appendPiece(text) {
      if (!text) return;
      if (lastY !== null && Math.abs(currentY - lastY) > 2) {
        flushLine();
      }
      lastY = currentY;
      currentLine += text;
    }

    function decodeToken(tok) {
      if (!tok) return "";
      if (tok.type === "lit") return decodePdfLiteralString(tok.value);
      if (tok.type === "hex") return decodePdfHexString(tok.value, cmaps);
      return "";
    }

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.type === "bracket" && tok.value === "[") {
        const arr = [];
        i += 1;
        while (i < tokens.length && !(tokens[i].type === "bracket" && tokens[i].value === "]")) {
          arr.push(tokens[i]);
          i += 1;
        }
        operands.push({ type: "array", value: arr });
        continue;
      }
      if (tok.type !== "op") {
        operands.push(tok);
        continue;
      }

      const op = tok.value;
      if (op === "BT") {
        inText = true;
        currentY = 0;
      } else if (op === "ET") {
        flushLine();
        inText = false;
        lastY = null;
      } else if (inText && (op === "Td" || op === "TD")) {
        const ty = operands[operands.length - 1]?.value;
        if (typeof ty === "number") {
          currentY += ty;
          if (Math.abs(ty) > 2) flushLine();
          else if (currentLine && !currentLine.endsWith(" ")) currentLine += " ";
        }
      } else if (inText && op === "Tm") {
        const f = operands[operands.length - 1]?.value;
        if (typeof f === "number") {
          if (lastY !== null && Math.abs(f - lastY) > 2) {
            flushLine();
          } else if (currentLine && !currentLine.endsWith(" ")) {
            currentLine += " ";
          }
          currentY = f;
        }
      } else if (inText && op === "T*") {
        flushLine();
      } else if (inText && op === "Tj") {
        appendPiece(decodeToken(operands[operands.length - 1]));
      } else if (inText && op === "TJ") {
        const arrTok = operands[operands.length - 1];
        if (arrTok?.type === "array") {
          let buf = "";
          for (const item of arrTok.value) {
            if (item.type === "num") {
              if (item.value < -120 && buf && !buf.endsWith(" ")) buf += " ";
            } else {
              buf += decodeToken(item);
            }
          }
          appendPiece(buf);
        }
      } else if (inText && (op === "'" || op === '"')) {
        flushLine();
        appendPiece(decodeToken(operands[operands.length - 1]));
      }

      operands.length = 0;
    }

    flushLine();
    return lines.join("\n").trim();
  }

  async function parsePdfBuffer(bytes) {
    const rawLatin1 = latin1Decoder.decode(bytes);
    const decompressedStreams = [];
    const cmaps = [];

    let cursor = 0;
    while (cursor < rawLatin1.length) {
      const streamIdx = rawLatin1.indexOf("stream", cursor);
      if (streamIdx === -1) break;
      const dictStart = Math.max(0, rawLatin1.lastIndexOf("<<", streamIdx));
      const dictText = rawLatin1.slice(dictStart, streamIdx);

      let dataStart = streamIdx + 6;
      if (rawLatin1[dataStart] === "\r" && rawLatin1[dataStart + 1] === "\n") dataStart += 2;
      else if (rawLatin1[dataStart] === "\n" || rawLatin1[dataStart] === "\r") dataStart += 1;

      const endIdx = rawLatin1.indexOf("endstream", dataStart);
      if (endIdx === -1) break;
      cursor = endIdx + 9;

      let dataEnd = endIdx;
      while (dataEnd > dataStart && (bytes[dataEnd - 1] === 0x0a || bytes[dataEnd - 1] === 0x0d)) {
        dataEnd -= 1;
      }

      const slice = bytes.subarray(dataStart, dataEnd);
      const isFlate = /\/FlateDecode\b/.test(dictText);
      let decodedBytes = slice;
      if (isFlate) {
        const inflated = await tryInflate(slice);
        if (!inflated) continue;
        decodedBytes = inflated;
      }

      const decodedText = latin1Decoder.decode(decodedBytes);
      const cmap = parseToUnicodeCMap(decodedText);
      if (cmap) {
        cmaps.push(cmap);
      } else if (/\bBT\b/.test(decodedText)) {
        decompressedStreams.push(decodedText);
      }
    }

    const pages = [];
    for (const streamText of decompressedStreams) {
      const extracted = extractTextFromPdfContent(streamText, cmaps);
      if (extracted) pages.push(extracted);
    }

    return pages.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function parseRtfText(raw) {
    const skippedDestinations = new Set([
      "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
      "header", "footer", "listtable", "listoverridetable", "revtbl"
    ]);
    let out = "";
    let groupDepth = 0;
    let skipDepth = null;
    let i = 0;

    while (i < raw.length) {
      const ch = raw[i];
      if (ch === "{") {
        groupDepth += 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        if (skipDepth === groupDepth) skipDepth = null;
        groupDepth = Math.max(0, groupDepth - 1);
        i += 1;
        continue;
      }
      if (skipDepth !== null && groupDepth >= skipDepth) {
        i += 1;
        continue;
      }
      if (ch === "\\") {
        i += 1;
        if (i >= raw.length) break;
        const next = raw[i];
        if (next === "\\" || next === "{" || next === "}") {
          out += next;
          i += 1;
        } else if (next === "*") {
          skipDepth = groupDepth;
          i += 1;
        } else if (next === "'") {
          const hex = raw.slice(i + 1, i + 3);
          if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 3;
          } else {
            i += 1;
          }
        } else if (next === "~") {
          out += " ";
          i += 1;
        } else if (next === "\r" || next === "\n") {
          out += "\n";
          i += 1;
        } else {
          let word = "";
          while (i < raw.length && /[A-Za-z]/.test(raw[i])) word += raw[i++];
          let param = "";
          if (raw[i] === "-" || /\d/.test(raw[i] || "")) {
            if (raw[i] === "-") param += raw[i++];
            while (i < raw.length && /\d/.test(raw[i])) param += raw[i++];
          }
          if (raw[i] === " ") i += 1;

          if (skippedDestinations.has(word)) {
            skipDepth = groupDepth;
          } else if (word === "par" || word === "line") {
            out += "\n";
          } else if (word === "tab") {
            out += " ";
          } else if (word === "u" && param) {
            const code = parseInt(param, 10);
            if (!Number.isNaN(code)) {
              out += String.fromCodePoint(code < 0 ? code + 65536 : code);
            }
            if (raw[i] === "?") i += 1;
          }
        }
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    }

    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function parseResumeFile(file) {
    if (!file) throw new Error("No file selected.");
    const name = file.name || "resume";
    const ext = (name.split(".").pop() || "").toLowerCase();
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    const isPdfMagic =
      bytes.length >= 4 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46;
    const isZipMagic =
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04;

    if (ext === "pdf" || isPdfMagic) {
      const text = await parsePdfBuffer(bytes);
      if (text.length < 30) {
        throw new Error(
          "Could not extract text from this PDF (it may be a scanned image). Please use a text-based PDF, DOCX, or TXT file."
        );
      }
      return { text, format: "PDF", fileName: name };
    }

    if (ext === "docx" || isZipMagic) {
      const text = await parseDocxBuffer(bytes);
      if (!text) {
        throw new Error("No readable text found in this DOCX file.");
      }
      return { text, format: "DOCX", fileName: name };
    }

    const decoded = utf8Decoder.decode(bytes).replace(/^\uFEFF/, "");
    if (ext === "rtf" || decoded.trimStart().startsWith("{\\rtf")) {
      const text = parseRtfText(decoded);
      if (!text) throw new Error("No readable text found in this RTF file.");
      return { text, format: "RTF", fileName: name };
    }

    if (ext === "doc") {
      throw new Error("Legacy binary .doc files are not supported. Please save as .docx or .pdf.");
    }

    const plain = decoded.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!plain) {
      throw new Error("The selected file is empty.");
    }
    return { text: plain, format: ext ? ext.toUpperCase() : "TEXT", fileName: name };
  }

  function extractProfileFromResume(resumeText) {
    const text = (resumeText || "").replace(/\r\n/g, "\n").trim();
    if (!text) return {};

    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    const extracted = {};

    const emailMatch = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
    if (emailMatch) extracted.email = emailMatch[0];

    const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_.-]+/i);
    if (linkedinMatch) {
      extracted.linkedin = /^https?:/i.test(linkedinMatch[0])
        ? linkedinMatch[0]
        : `https://${linkedinMatch[0]}`;
    }

    const phoneWithCc = text.match(/(\+\d{1,3})[\s.-]?(\d{10})\b/);
    if (phoneWithCc) {
      extracted.countryCode = phoneWithCc[1];
      extracted.phone = phoneWithCc[2];
    } else {
      const intlPhone = text.match(/(\+\d{1,3})[\s.-]?((?:\d[\s.-]?){7,12}\d)\b/);
      if (intlPhone) {
        extracted.countryCode = intlPhone[1];
        const digits = intlPhone[2].replace(/\D/g, "");
        extracted.phone = digits.length > 10 ? digits.slice(-10) : digits;
      } else {
        const localPhone = text.match(/\b([6-9]\d{9})\b/);
        if (localPhone) extracted.phone = localPhone[1];
      }
    }

    const headerLines = lines.slice(0, 6);
    for (const line of headerLines) {
      if (
        /^(resume|curriculum vitae|cv|profile|summary)$/i.test(line) ||
        /@|linkedin\.com|github\.com|https?:|\+\d|\d{6,}/i.test(line)
      ) {
        continue;
      }
      const words = line.replace(/[^A-Za-z.\s-]/g, " ").trim().split(/\s+/);
      if (words.length >= 2 && words.length <= 4 && line.length <= 45) {
        extracted.fullName = words
          .map((w) =>
            w === w.toUpperCase() && w.length > 1
              ? w[0] + w.slice(1).toLowerCase()
              : w
          )
          .join(" ");
        break;
      }
    }

    for (const line of headerLines) {
      const segments = line.split(/[|•·]/).map((s) => s.trim());
      for (const seg of segments) {
        if (/@|linkedin|github|http|\+\d|\d{5,}/i.test(seg)) continue;
        const locParts = seg.split(",").map((p) => p.trim()).filter(Boolean);
        if (locParts.length >= 2 && locParts.length <= 3 && seg.length <= 60) {
          extracted.city = locParts[0];
          if (locParts.length === 3) {
            extracted.state = locParts[1];
            extracted.country = locParts[2];
          } else {
            extracted.country = locParts[1];
          }
          extracted.location = locParts.join(", ");
          break;
        }
      }
      if (extracted.city) break;
    }

    const expMatch = text.match(/(\d+(?:\.\d+)?)\+?\s*years?\s+of\s+(?:[a-z]+\s+){0,3}experience/i);
    if (expMatch) {
      extracted.experience = expMatch[1];
    }

    const expSectionIdx = lines.findIndex((l) =>
      /^(work\s+experience|experience|employment(\s+history)?|professional\s+experience)$/i.test(
        l.replace(/[:\-]/g, "").trim()
      )
    );
    if (expSectionIdx !== -1) {
      for (let i = expSectionIdx + 1; i < Math.min(lines.length, expSectionIdx + 6); i += 1) {
        const line = lines[i];
        if (/^[-•*]/.test(line)) continue;
        const roleCompany = line.match(
          /^([^—–|-]{2,55}?)\s*[—–|-]\s*([^—–|(\n]{2,60}?)(?:\s*\([^)]*(?:\d{4}|Present)[^)]*\)|\s*[—–|-]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{4}|Present)|\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{4}|Present)|$)/i
        );
        if (roleCompany) {
          extracted.jobTitle = roleCompany[1].trim();
          extracted.company = roleCompany[2].trim();
          break;
        }
        const atMatch = line.match(/^([^—–|-]{2,50}?)\s+at\s+([^—–|(\n]{2,55})/i);
        if (atMatch) {
          extracted.jobTitle = atMatch[1].trim();
          extracted.company = atMatch[2].trim();
          break;
        }
      }
    }

    return extracted;
  }

  globalThis.ResumeParser = {
    parseResumeFile,
    parsePdfBuffer,
    parseDocxBuffer,
    parseRtfText,
    extractProfileFromResume
  };
})();
