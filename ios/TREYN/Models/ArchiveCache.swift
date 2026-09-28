import Foundation

/// The archive as it last loaded, kept on the phone so it opens on a plane.
///
/// Written after every successful load and read before the first one, so the list is
/// there at once and the network only refreshes it. Only what the person had already
/// seen: their journeys and the month's allowance. Drafts waiting for review are not
/// kept — confirming one needs the server anyway.
nonisolated struct ArchiveSnapshot: Codable, Sendable {
    /// Whose archive this is. A snapshot is never shown to anybody else signed in on the
    /// same phone.
    let ownerId: String
    let journeys: [Journey]
    let quota: ImportQuotaDTO?
    let savedAt: Date
}

nonisolated enum ArchiveCache {
    private static var url: URL? {
        try? FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "archive-snapshot.json")
    }

    static func load(for ownerId: String) -> ArchiveSnapshot? {
        guard let url, let data = try? Data(contentsOf: url),
              let snapshot = try? JSONDecoder().decode(ArchiveSnapshot.self, from: data),
              snapshot.ownerId == ownerId
        else { return nil }
        return snapshot
    }

    static func save(_ snapshot: ArchiveSnapshot) {
        guard let url, let data = try? JSONEncoder().encode(snapshot) else { return }
        // Encrypted at rest with the device, and unreadable before the first unlock.
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// On sign-out: the phone should not keep somebody's travel history once they leave.
    static func clear() {
        guard let url else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
