namespace myforfeit;

public sealed record MusicTrack(string Id, string Title, string Folder);

public sealed record MusicSearchMetadata(string Title, string[] Artists, string Album);
