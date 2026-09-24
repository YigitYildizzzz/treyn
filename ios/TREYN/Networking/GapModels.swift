import Foundation

/// A leg the archive noticed was missing.
///
/// Not a model's guess — a comparison. The previous record ended in Edinburgh and the next
/// one starts in Glasgow, so something happened in between. That is arithmetic, which is
/// why it costs nothing and cannot invent a journey that did not happen.
nonisolated struct GapPlaceDTO: Decodable, Sendable, Hashable {
    let id: String
    let city: String
    let code: String?
}

nonisolated struct GapDTO: Decodable, Sendable, Hashable, Identifiable {
    let afterItemId: String
    let beforeItemId: String
    let from: GapPlaceDTO
    let to: GapPlaceDTO
    let opensAt: Date
    let closesAt: Date
    let availableMinutes: Int
    /// Null when either end is unlocated — an unknown distance, not a zero one.
    let greatCircleKm: Double?
    /// Modes that could plausibly cover this distance in this window, most likely first.
    let likelyModes: [String]
    /// Written server-side so the app and the server never ask it differently.
    let question: String

    var id: String { "\(afterItemId)-\(beforeItemId)" }

    /// "Edinburgh to Glasgow, about 67 km".
    var route: String {
        guard let km = greatCircleKm, km > 0 else { return "\(from.city) to \(to.city)" }
        let distance = Measurement(value: km, unit: UnitLength.kilometers)
            .formatted(.measurement(width: .abbreviated, usage: .road,
                                    numberFormatStyle: .number.precision(.fractionLength(0))))
        return "\(from.city) to \(to.city) · \(distance)"
    }

    /// The modes worth offering, with the plausible ones first and the rest still there.
    ///
    /// Never only the plausible ones: the analysis works from distance and time, and a
    /// person who actually drove overnight should not find their answer missing.
    var modeChoices: [String] {
        let all = ["train", "bus", "ferry", "flight"]
        return likelyModes.filter(all.contains) + all.filter { !likelyModes.contains($0) }
    }
}

nonisolated struct GapsResponse: Decodable, Sendable {
    let gaps: [GapDTO]
}

nonisolated struct FillGapBody: Encodable, Sendable {
    let afterItemId: String
    let beforeItemId: String
    let mode: String
    let departureLocal: String?
    let arrivalLocal: String?
    let carrier: String?
}
