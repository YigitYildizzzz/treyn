import Foundation

/// The same money, in another currency.
nonisolated struct ConversionDTO: Codable, Sendable, Hashable {
    let currency: String
    let amountMinor: Int
    /// The day whose rates produced this.
    let asOf: String
    /// True when that day had no published rate and an earlier one was used.
    let approximate: Bool
}

/// What a record cost.
///
/// Money and miles are kept apart and never added together. There is no true answer to
/// what a mile is worth, and a screen that invents one is a screen the traveller cannot
/// check — which is the opposite of what an archive is for.
nonisolated struct PaymentDTO: Codable, Sendable, Hashable {
    let id: String
    let amountMinor: Int?
    let currency: String?
    /// `2025-01-02` — the day the card was charged, not the day of travel.
    let paidOn: String?
    let miles: Int?
    let milesProgram: String?
    let note: String?
    /// Other records this same payment covers. A return ticket is one charge.
    let coversRecordIds: [String]

    /// What it was worth on the day it was paid.
    let then: [ConversionDTO]
    /// What the same amount is worth today.
    let now: [ConversionDTO]
    let approximate: Bool

    var hasMoney: Bool { amountMinor != nil && currency != nil }
    var hasMiles: Bool { (miles ?? 0) > 0 }
}

nonisolated struct PaymentBody: Encodable, Sendable {
    var amountMinor: Int?
    var currency: String?
    var paidOn: String?
    var miles: Int?
    var milesProgram: String?
    var note: String?
}

nonisolated struct PaymentResponse: Decodable, Sendable {
    let ok: Bool
    let payment: PaymentDTO?
}

// MARK: - Presentation

nonisolated enum Money {
    /// How many decimal places a currency has, where that is not two.
    ///
    /// Mirrors the server's table. Duplicated on purpose rather than fetched: it is a
    /// property of the currency rather than of our data, it has not changed in decades,
    /// and a screen that cannot format a number until a request returns is a screen that
    /// flashes the wrong number first.
    private static let exponent: [String: Int] = [
        "BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0, "KMF": 0, "KRW": 0,
        "PYG": 0, "RWF": 0, "UGX": 0, "VND": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
        "BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
    ]

    static func exponent(for currency: String) -> Int {
        exponent[currency.uppercased()] ?? 2
    }

    static func major(_ minor: Int, _ currency: String) -> Decimal {
        Decimal(minor) / pow(10, exponent(for: currency))
    }

    static func minor(_ major: Decimal, _ currency: String) -> Int {
        let scaled = major * pow(10, exponent(for: currency))
        return NSDecimalNumber(decimal: scaled).rounding(
            accordingToBehavior: NSDecimalNumberHandler(
                roundingMode: .plain, scale: 0,
                raiseOnExactness: false, raiseOnOverflow: false,
                raiseOnUnderflow: false, raiseOnDivideByZero: false,
            ),
        ).intValue
    }

    /// "10,000.00 ₺" — the currency's own symbol and the reader's own grouping.
    static func formatted(_ minor: Int, _ currency: String) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencyCode = currency.uppercased()
        formatter.locale = .autoupdatingCurrent
        formatter.maximumFractionDigits = exponent(for: currency)
        formatter.minimumFractionDigits = 0
        return formatter.string(from: NSDecimalNumber(decimal: major(minor, currency)))
            ?? "\(major(minor, currency)) \(currency)"
    }
}
