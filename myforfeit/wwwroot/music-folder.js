const savedFolderKey = "music.savedFolder";
const storageName = "music-library";

async function openLibrary() {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(storageName, { create: true });
}

export async function restoreFolder() {
    const lock = navigator.locks;
    return lock ? lock.request(storageName, { mode: "shared" }, readFolder) : readFolder();
}

async function readFolder() {
    const key = localStorage.getItem(savedFolderKey);
    if (!key) return null;

    const library = await openLibrary();
    const directory = await library.getDirectoryHandle(key);
    const manifestFile = await (await directory.getFileHandle("library.json")).getFile();
    const { folder, tracks } = JSON.parse(await manifestFile.text());
    const entries = [];
    for (const [index, track] of tracks.entries()) {
        const handle = await directory.getFileHandle(`${index}.mp3`);
        const file = await handle.getFile();
        entries.push({ track, file: file.slice(0, file.size, "audio/mpeg") });
    }
    return { folder, entries };
}

export async function saveFolder(folder, entries) {
    const lock = navigator.locks;
    if (lock) await lock.request(storageName, () => replaceFolder(folder, entries));
    else await replaceFolder(folder, entries);
}

async function replaceFolder(folder, entries) {
    const library = await openLibrary();
    const previous = localStorage.getItem(savedFolderKey);
    const key = crypto.randomUUID();
    try {
        await writeFolder(key, folder, entries);
        localStorage.setItem(savedFolderKey, key);
    } catch (error) {
        await library.removeEntry(key, { recursive: true }).catch(console.warn);
        throw error;
    }

    try {
        if (navigator.locks) {
            // Clean up imports interrupted by a browser close as well as the previous folder.
            for await (const [name] of library.entries()) {
                if (name !== key)
                    await library.removeEntry(name, { recursive: true }).catch(console.warn);
            }
        } else if (previous) {
            await library.removeEntry(previous, { recursive: true }).catch(console.warn);
        }
    } catch (error) {
        console.warn("Couldn’t clean up an older MP3 import", error);
    }
}

function writeFolder(key, folder, entries) {
    const worker = new Worker(new URL("./music-folder-writer.js", import.meta.url));
    return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
            if (data.ok) resolve();
            else reject(new Error(data.message));
        };
        worker.onerror = event => reject(event.error ?? new Error("Couldn’t save the MP3 folder."));
        worker.onmessageerror = () => reject(new Error("Couldn’t read the MP3 folder."));
        worker.postMessage({ storageName, key, folder, entries });
    }).finally(() => worker.terminate());
}
