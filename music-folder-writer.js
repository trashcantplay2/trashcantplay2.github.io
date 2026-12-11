// Safari 18 supports synchronous OPFS writes in a worker.
async function writeFile(directory, name, contents) {
    const file = await directory.getFileHandle(name, { create: true });
    const writer = await file.createSyncAccessHandle();
    const reader = contents.stream().getReader();
    let offset = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const bytesWritten = writer.write(value, { at: offset });
            if (bytesWritten !== value.byteLength)
                throw new Error("There isn’t enough space to save the MP3 folder.");
            offset += bytesWritten;
        }
        writer.truncate(offset);
        writer.flush();
    } finally {
        writer.close();
        await reader.cancel();
    }
}

self.onmessage = async ({ data: { storageName, key, folder, entries } }) => {
    try {
        const root = await navigator.storage.getDirectory();
        const library = await root.getDirectoryHandle(storageName);
        const directory = await library.getDirectoryHandle(key, { create: true });
        for (const [index, { file }] of entries.entries())
            await writeFile(directory, `${index}.mp3`, file);

        const tracks = entries.map(({ track }) => track);
        const manifest = new Blob([JSON.stringify({ folder, tracks })]);
        await writeFile(directory, "library.json", manifest);
        self.postMessage({ ok: true });
    } catch (error) {
        self.postMessage({ ok: false, message: error.message });
    }
};
