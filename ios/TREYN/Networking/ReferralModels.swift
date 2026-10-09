import Foundation

/// How an invitation is doing.
///
/// The rules travel with the numbers rather than being written into the app, so the screen
/// cannot promise something the server will not pay. A reward programme where the app and
/// the server disagree is one where somebody is told they earned a month and did not.
nonisolated struct ReferralRules: Decodable, Sendable {
    let pointsPerReferral: Int
    let referralsPerFreeMonth: Int
    /// One sentence, written server-side, saying what actually counts.
    let qualifies: String
}

nonisolated struct ReferralProgress: Decodable, Sendable {
    let have: Int
    let need: Int
}

nonisolated struct ReferralSummary: Decodable, Sendable {
    let code: String
    /// Friends who invited, arrived, and archived a real trip.
    let qualified: Int
    /// Friends who joined but have not filed anything yet.
    let pending: Int
    let monthsEarned: Int
    let towardsNext: ReferralProgress
    let yearlyCap: Int
    let rules: ReferralRules
    /// True until the account files its first trip or adds a code: the only window in which
    /// somebody's invitation can still be credited. Optional for older servers.
    let canEnterCode: Bool?

    /// The link a person actually shares. Built here rather than sent, because the code is
    /// the fact and the URL is a presentation of it.
    var shareURL: URL? { URL(string: "https://www.treyn.app/i/\(code)") }
}

nonisolated struct ClaimInviteBody: Encodable, Sendable {
    let code: String
}

nonisolated struct ClaimInviteResponse: Decodable, Sendable {
    let attached: Bool
    let reason: String?

    /// Why a code was not added, as something the person can act on.
    var refusal: String {
        switch reason {
        case "unknown_code": String(localized: "That code doesn't match anybody's invitation. Check it and try again.")
        case "self_referral": String(localized: "That's your own code. It's for the friends you invite.")
        case "already_travelling": String(localized: "Codes can only be added before your first trip is archived.")
        case "already_referred": String(localized: "You've already added an invitation.")
        default: String(localized: "That didn't work. Try again in a moment.")
        }
    }
}
