import Foundation

nonisolated struct MoneyDTO: Codable, Sendable, Hashable {
    let currency: String
    let amountMinor: Int

    var formatted: String { Money.formatted(amountMinor, currency) }
}

nonisolated struct MilesTotalDTO: Codable, Sendable, Hashable {
    let program: String?
    let miles: Int

    /// "45,000 Avios · The British Airways Club"
    var formatted: String { LoyaltyProgram.amountLine(miles, program: program) }
    /// "45,000 Avios", for a row that already names the programme.
    var count: String { LoyaltyProgram.countLine(miles, program: program) }
    var programTitle: String {
        guard let program, !program.isEmpty else { return "Miles" }
        return LoyaltyProgram.named(program)?.name ?? program
    }
}

/// What one trip cost, every payment at the rate on the day it was paid.
///
/// Free. It is only the sum of prices the person can already see one by one; putting an
/// addition behind a plan would be a cheap trick rather than a feature.
nonisolated struct TripSpendDTO: Codable, Sendable, Hashable {
    let journeyId: String
    let title: String
    let startsOn: String
    let then: MoneyDTO?
    let now: MoneyDTO?
    let miles: [MilesTotalDTO]

    var hasAnything: Bool { then != nil || !miles.isEmpty }
}

nonisolated struct CountrySpendDTO: Codable, Sendable, Hashable {
    let country: String
    let then: MoneyDTO
    let trips: Int
}

/// A year of travel, added up. The analysis Plus pays for.
nonisolated struct YearSpendDTO: Decodable, Sendable {
    let year: Int
    let currency: String
    let then: MoneyDTO
    let now: MoneyDTO
    let miles: [MilesTotalDTO]
    let trips: [TripSpendDTO]
    let byCountry: [CountrySpendDTO]
    let perKm: MoneyDTO?
    let pricedKm: Int
    /// Trips that year with no price at all. Said, so the total is not read as complete.
    let unpricedTrips: Int
}

/// The currency to add things up in: the one the person lives in.
///
/// From the device rather than a setting, because a traveller already told their phone
/// where they live, and asking again is a question with an obvious answer. The euro is the
/// fallback because every rate is quoted against it.
nonisolated enum DisplayCurrency {
    static var current: String {
        Locale.autoupdatingCurrent.currency?.identifier ?? "EUR"
    }
}
