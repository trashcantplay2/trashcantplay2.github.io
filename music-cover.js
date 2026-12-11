const maxTagLength = 32 * 1024 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function numberAt(bytes, offset, length, bits = 8) {
    let result = 0;
    for (let i = offset; i < offset + length; i++)
        result = result * (1 << bits) + bytes[i];
    return result;
}

function textAt(bytes, start, end) {
    return String.fromCharCode(...bytes.subarray(start, end));
}

function removeUnsynchronization(bytes) {
    const result = new Uint8Array(bytes.length);
    let length = 0;
    for (let i = 0; i < bytes.length; i++) {
        result[length++] = bytes[i];
        if (bytes[i] === 0xff && bytes[i + 1] === 0) i++;
    }
    return result.subarray(0, length);
}

function readPicture(bytes, version) {
    const encoding = bytes[0];
    if (encoding > 3 || bytes.length < 6) return null;
    let typeOffset, mime;
    if (version === 2) {
        mime = { JPG: "image/jpeg", PNG: "image/png", GIF: "image/gif" }[textAt(bytes, 1, 4)];
        typeOffset = 4;
    } else {
        const mimeEnd = bytes.indexOf(0, 1);
        if (mimeEnd < 0 || mimeEnd > 64) return null;
        mime = textAt(bytes, 1, mimeEnd).toLowerCase();
        if (mime === "image/jpg") mime = "image/jpeg";
        typeOffset = mimeEnd + 1;
    }
    if (!imageTypes.has(mime)) return null;

    const step = encoding === 1 || encoding === 2 ? 2 : 1;
    for (let i = typeOffset + 1; i + step < bytes.length; i += step) {
        if (bytes[i] === 0 && (step === 1 || bytes[i + 1] === 0))
            return { front: bytes[typeOffset] === 3, image: new Blob([bytes.subarray(i + step)], { type: mime }) };
    }
    return null;
}

async function* readFrames(file, names) {
    const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (header.length !== 10 || textAt(header, 0, 3) !== "ID3") return null;
    const version = header[3];
    if (version < 2 || version > 4 || (version === 2 && header[5] & 0x40)) return null;
    if (header.subarray(6).some(byte => byte > 127)) return null;
    const length = numberAt(header, 6, 4, 7);
    if (length > maxTagLength || length > file.size - 10) return null;

    let tag = new Uint8Array(await file.slice(10, 10 + length).arrayBuffer());
    const unsynchronized = Boolean(header[5] & 0x80);
    if (unsynchronized && version < 4) tag = removeUnsynchronization(tag);

    let offset = 0;
    if (version > 2 && header[5] & 0x40) {
        if (tag.length < 4) return null;
        offset = version === 3 ? 4 + numberAt(tag, 0, 4) : numberAt(tag, 0, 4, 7);
        if (offset < 4) return null;
    }

    const nameLength = version === 2 ? 3 : 4;
    const frameHeaderLength = version === 2 ? 6 : 10;
    while (offset + frameHeaderLength <= tag.length && tag[offset] !== 0) {
        const size = numberAt(tag, offset + nameLength, version === 2 ? 3 : 4, version === 4 ? 7 : 8);
        const name = textAt(tag, offset, offset + nameLength);
        const flags = version === 2 ? 0 : tag[offset + 9];
        const start = offset + frameHeaderLength;
        offset = start + size;
        if (offset > tag.length) break;
        if (!names.includes(name)) continue;

        // Compressed and encrypted frames cannot be read as raw images.
        if ((version === 3 && flags & 0xc0) || (version === 4 && flags & 0x0c)) continue;
        let frame = tag.subarray(start, offset);
        if (version === 4 && (unsynchronized || flags & 0x02)) frame = removeUnsynchronization(frame);
        if ((version === 3 && flags & 0x20) || (version === 4 && flags & 0x40)) frame = frame.subarray(1);
        if (version === 4 && flags & 0x01) frame = frame.subarray(4);
        yield { name, frame, version };
    }
}

export async function readMp3Cover(file) {
    let fallback = null;
    for await (const { frame, version } of readFrames(file, ["APIC", "PIC"])) {
        const picture = readPicture(frame, version);
        if (picture?.front) return picture.image;
        fallback ??= picture?.image ?? null;
    }
    return fallback;
}

export async function readMp3Metadata(file) {
    const fields = { TIT2: "title", TT2: "title", TPE1: "artists", TP1: "artists", TALB: "album", TAL: "album" };
    const metadata = { title: "", artists: [], album: "" };
    for await (const { name, frame, version } of readFrames(file, Object.keys(fields))) {
        if (frame.length > 65536) continue;
        const encoding = frame[0];
        const text = frame.subarray(1);
        let decoded;
        if (encoding === 0) {
            decoded = Array.from(text, byte => String.fromCharCode(byte)).join("");
        } else if (encoding === 1 && text[0] === 0xfe && text[1] === 0xff) {
            decoded = new TextDecoder("utf-16be").decode(text);
        } else if (encoding > 0 && encoding < 4) {
            const encodings = ["", "utf-16le", "utf-16be", "utf-8"];
            decoded = new TextDecoder(encodings[encoding]).decode(text);
        } else {
            continue;
        }
        const field = fields[name];
        if (field === "artists") {
            if (!metadata.artists.length)
                metadata.artists = decoded.split(version === 4 ? /\0/ : /\0|\s+\/\s+/)
                    .map(artist => artist.trim()).filter(Boolean);
        } else {
            metadata[field] ||= decoded.split("\0")[0].trim();
        }
        if (metadata.title && metadata.artists.length && metadata.album) return metadata;
    }

    if (file.size >= 128) {
        const legacy = new Uint8Array(await file.slice(-128).arrayBuffer());
        if (textAt(legacy, 0, 3) === "TAG") {
            metadata.title ||= legacyText(legacy, 3, 33);
            metadata.album ||= legacyText(legacy, 63, 93);
            const artist = legacyText(legacy, 33, 63);
            if (!metadata.artists.length && artist) metadata.artists = [artist];
        }
    }
    return metadata;
}

function legacyText(bytes, start, end) {
    return textAt(bytes, start, end).split("\0")[0].trim();
}
