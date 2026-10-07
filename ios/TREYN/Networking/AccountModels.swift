import Foundation

/// What is actually true about this account.
///
/// Every field here used to be a constant in the view — a name, an address, "11 of 30".
/// The settings screen is where somebody goes to check what they are paying for and where
/// their mail should be sent, which makes an invented answer worse there than anywhere
/// else in the app.
nonisolated struct QuotaDTO: Decodable, Sendable {
    let used: Int
    let allowance: Int
    let remaining: Int
    /// Day of the month the allowance resets, derived from when they subscribed.
    let resetsOnDay: Int
    let periodStart: String
    /// One allowance for a whole family on 777. Optional for servers from before families.
    let sharedWithFamily: Bool?
    /// 777's first month, which reads more so past trips can come in at once.
    let firstMonth: Bool?
}

nonisolated struct ArchiveCountsDTO: Decodable, Sendable {
    let journeys: Int
    let records: Int
}

/// Where somebody stands, from verified travel in the last twelve months.
nonisolated struct StatusDTO: Decodable, Sendable {
    let tier: String
    let points: Int
    /// Nil at the top rung.
    let next: String?
    let pointsToNext: Int?
    /// 0…1 across the current rung, not from zero.
    let progress: Double
}

/// Trips in the phone's own calendar, a Plus feature.
nonisolated struct CalendarDTO: Decodable, Sendable {
    /// Whether this plan has it.
    let included: Bool
    /// The feed's address once it has been set up; nil before.
    let url: String?
}

nonisolated struct CalendarLinkDTO: Decodable, Sendable {
    let url: String
}

nonisolated struct CapabilitiesDTO: Decodable, Sendable {
    /// False until the Apple Developer account's pass certificate is on the server.
    let wallet: Bool
}

nonisolated struct AccountDTO: Decodable, Sendable {
    let email: String
    let displayName: String?
    /// Optional: servers from before the app asked do not send it.
    let termsAccepted: Bool?
    /// The number on the card, the same one the Wallet pass prints. Optional so an older
    /// server's answer still decodes.
    let memberNumber: String?
    let importAddress: String
    let memberSince: Date
    /// "member", "plus" or "tier777".
    let plan: String
    /// "free", "store", "referral" or "family" — what is paying for the plan.
    let planSource: String
    let planRenewsAt: Date?
    let quota: QuotaDTO
    let archive: ArchiveCountsDTO
    let status: StatusDTO
    /// What the server can do for this account right now.
    let capabilities: CapabilitiesDTO
    /// Optional so an account answer from before the calendar still decodes.
    let calendar: CalendarDTO?
    /// Optional for the same reason, from before families.
    let family: FamilyDTO?
    /// Optional for the same reason, from before permission was asked for.
    let aiConsent: AIConsentDTO?

    /// What to call someone when they have not told us their name.
    ///
    /// The local part of their address, rather than a placeholder: it is at least
    /// theirs, and "Traveller" reads like a form letter.
    var presentedName: String {
        if let displayName, !displayName.isEmpty { return displayName }
        return String(email.prefix(while: { $0 != "@" }))
    }

    var planLabel: String {
        switch plan {
        case "plus": "Plus"
        case "tier777": "777"
        default: "Free"
        }
    }

    var planDetail: String {
        switch planSource {
        case "referral": "Earned by inviting friends"
        case "family": "Shared by \(family?.owner?.presentedName ?? "your family")"
        case "store": planRenewsAt == nil ? "Active" : "Renews \(Fmt.dayMonth(planRenewsAt!))"
        default: "No subscription"
        }
    }
}

nonisolated struct ImportAddressDTO: Decodable, Sendable {
    let importAddress: String
}

nonisolated struct PurchaseVerified: Decodable, Sendable {
    let ok: Bool
    let productId: String
    let validUntil: Date?
}

/// The name as the server kept it: tidied of stray spaces, otherwise as typed.
nonisolated struct DisplayNameDTO: Decodable, Sendable {
    let displayName: String
}
