import Foundation

/// What the card screen last heard from the server, so the card still reads right without
/// a signal: the member number, the plan and the status, and nothing else. The address,
/// the import address and the calendar link stay off the phone.
nonisolated struct CardSnapshot: Codable, Sendable {
    let ownerId: String
    let memberNumber: String?
    let planLabel: String
    let planDetail: String
    let tier: String
    let points: Int
    let next: String?
    let pointsToNext: Int?
    let wallet: Bool
    let savedAt: Date

    init(ownerId: String, account: AccountDTO, savedAt: Date = .now) {
        self.ownerId = ownerId
        memberNumber = account.memberNumber
        planLabel = account.planLabel
        planDetail = account.planDetail
        tier = account.status.tier
        points = account.status.points
        next = account.status.next
        pointsToNext = account.status.pointsToNext
        wallet = account.capabilities.wallet
        self.savedAt = savedAt
    }
}

/// The card's saved copy, kept beside the archive's and cleared with it on sign-out.
nonisolated enum CardCache {
    private static var url: URL? {
        try? FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "card-snapshot.json")
    }

    static func load(for ownerId: String) -> CardSnapshot? {
        guard let url, let data = try? Data(contentsOf: url),
              let snapshot = try? JSONDecoder().decode(CardSnapshot.self, from: data),
              snapshot.ownerId == ownerId
        else { return nil }
        return snapshot
    }

    static func save(_ snapshot: CardSnapshot) {
        guard let url, let data = try? JSONEncoder().encode(snapshot) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func clear() {
        guard let url else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
