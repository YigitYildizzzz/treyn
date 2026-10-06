import Foundation

/// Who has seen the first-run screen on this phone.
///
/// The server knows whether reading bookings is allowed, but not that somebody saw the
/// question and chose to leave it, and the phone knows only whether notifications were
/// ever asked for. The one fact neither keeps — this person has been asked, here — is
/// kept in a small file: a list of opaque account ids, nothing about anybody's travel.
nonisolated enum OnboardingRecord {
    private static var url: URL? {
        try? FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "onboarding-seen.json")
    }

    static func hasSeen(_ userId: String) -> Bool {
        seen().contains(userId)
    }

    static func markSeen(_ userId: String) {
        guard let url, let data = try? JSONEncoder().encode(seen().union([userId]).sorted()) else { return }
        try? data.write(to: url, options: .atomic)
    }

    private static func seen() -> Set<String> {
        guard let url, let data = try? Data(contentsOf: url),
              let ids = try? JSONDecoder().decode([String].self, from: data)
        else { return [] }
        return Set(ids)
    }
}
