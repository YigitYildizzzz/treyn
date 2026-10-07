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

    /// Still ahead: the trip is coming, so the leg is a plan to make, not a memory to add.
    var isAhead: Bool { closesAt > .now }

    /// "How are you getting from Rome to Florence?" for a trip still to come; the server's
    /// own "Did you travel from…?" for one that happened.
    var prompt: String {
        isAhead ? String(localized: "How are you getting from \(from.city) to \(to.city)?") : question
    }

    /// Roughly how long the leg takes by this mode, from the distance alone — not from a
    /// timetable, and said as "about". Rails and roads bend, so the straight line is
    /// stretched; the speeds are what intercity trains and coaches average in Europe, where
    /// most of these gaps are (Rome to Florence comes out near the real hour and a half). A
    /// flight's hours include getting to the airport and through it, which is why it so
    /// rarely wins a short hop.
    func estimate(for mode: String) -> String? {
        guard let km = greatCircleKm, km > 0 else { return nil }
        let hours: Double
        switch mode {
        case "train": hours = km * 1.15 / 150
        case "bus": hours = km * 1.2 / 80
        case "ferry": hours = km / 30 + 0.5
        case "flight": hours = km / 750 + 2.5
        default: return nil
        }
        // To the quarter hour: anything finer would read as a timetable.
        let quarters = max((hours * 4).rounded(), 1)
        return Fmt.duration(quarters * 15 * 60)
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
