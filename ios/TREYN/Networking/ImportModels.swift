import Foundation

/// What the parser read out of a document, before anyone has agreed to it.
///
/// Times here are **local wall times** with no zone: `2026-09-27T07:15` is what the ticket
/// says, and a flight leaving at 07:15 leaves at 07:15 regardless of where the reader is
/// standing. They are decoded as strings on purpose, because turning them into instants
/// requires a zone the document did not supply, and guessing one is how a departure
/// silently moves three hours.
nonisolated struct DraftRecordDTO: Decodable, Sendable, Identifiable, Hashable {
    let kind: String
    let mode: String?
    let carrier: String?
    let serviceCode: String?

    let originCity: String?
    let originCode: String?
    let destinationCity: String?
    let destinationCode: String?

    let departureLocal: String?
    let arrivalLocal: String?

    let property: String?
    let checkIn: String?
    let checkOut: String?

    /// How you travelled, and on what.
    let cabinClass: String?
    let fareBrand: String?
    let aircraftRegistration: String?
    let roomType: String?

    /// Fields the parser was not sure about. Shown in amber; never silently accepted.
    let lowConfidenceFields: [String]?
    /// Fields it could not find at all, which the person has to supply before confirming.
    let missingRequiredFields: [String]?

    /// Drafts have no server id of their own, so position within the job identifies them.
    var id: String {
        [kind, serviceCode, originCode, destinationCode, departureLocal, property]
            .compactMap { $0 }.joined(separator: "|")
    }

    var isStay: Bool { kind == "stay" }
    var uncertain: Set<String> { Set(lowConfidenceFields ?? []) }
    var missing: [String] { missingRequiredFields ?? [] }
    var isReady: Bool { missing.isEmpty }
}

/// What the whole booking cost, as the parser read it.
///
/// One total for the document rather than a price per leg, because that is how a booking
/// is actually charged: a return ticket is one payment covering two flights, and putting
/// the total on each would say the trip cost twice what it did.
nonisolated struct DraftTotalDTO: Decodable, Sendable, Hashable {
    /// Digits as printed: "10000.00". Kept as text so nothing is lost to a float before
    /// it reaches minor units.
    let amount: String
    let currency: String
    /// The day it was paid, not the day of travel.
    let purchaseDate: String

    var readable: String? {
        guard let value = Decimal(string: amount, locale: Locale(identifier: "en_US_POSIX"))
        else { return nil }
        return Money.formatted(Money.minor(value, currency), currency)
    }
}

nonisolated struct DraftDTO: Decodable, Sendable {
    let records: [DraftRecordDTO]
    /// Null when the document did not state a total we could read.
    let total: DraftTotalDTO?
    let documentLanguage: String?
    let model: String?
    /// True when the document contained text shaped like instructions to the parser.
    /// Surfaced rather than hidden: a person forwarding a booking deserves to know their
    /// document tried to talk to our software.
    let containsInstructionLikeText: Bool?
}

nonisolated struct ImportJobDTO: Decodable, Sendable, Identifiable {
    let id: String
    let state: String
    let source: String
    let errorCode: String?
    let createdAt: Date
    let senderAddress: String?
    /// Present only while the job is waiting on the person.
    let draft: DraftDTO?

    var isWaitingForReview: Bool { state == "draft_ready" && draft != nil }
    /// Arrived after the month's allowance was used. Kept, not read yet.
    var isHeld: Bool { state == "held" }
    /// Arrived before the person allowed bookings to be read. Kept, not read, not counted.
    var isAwaitingConsent: Bool { state == "awaiting_consent" }
    var records: [DraftRecordDTO] { draft?.records ?? [] }
    var total: DraftTotalDTO? { draft?.total }
}

nonisolated struct ImportListDTO: Decodable, Sendable {
    let items: [ImportJobDTO]
    /// Optional so an older server that does not send it still decodes.
    let quota: ImportQuotaDTO?
    /// Optional for the same reason.
    let aiConsent: AIConsentDTO?
}

/// Whether bookings may be read by the AI model that reads them, and whose model it is.
nonisolated struct AIConsentDTO: Codable, Sendable, Equatable {
    let granted: Bool
    /// "Anthropic": said by name in the app, because "a third party" tells nobody anything.
    let provider: String
}

/// The month's allowance, as the list reports it.
nonisolated struct ImportQuotaDTO: Codable, Sendable, Equatable {
    /// "member", "plus" or "tier777".
    let plan: String
    let used: Int
    let allowance: Int
    let remaining: Int
    /// "2026-10-22": when the next allowance begins.
    let resetsOn: String
    /// One allowance for a whole family on 777. Optional: older servers, older saved copies.
    let sharedWithFamily: Bool?
    /// 777's first month, which reads up to 500.
    let firstMonth: Bool?

    /// What a held booking is waiting for, in words. Nil on 777, which has no bigger plan
    /// to point at — its bookings are read at the reset, and that is all there is to say.
    var upgrade: String? {
        switch plan {
        case "member": "Plus"
        case "plus": "777"
        default: nil
        }
    }
}

/// What the app sends back when the person confirms.
///
/// Mirrors the draft rather than the archive: the server materialises places, evidence
/// and journeys from this, and sending it a half-built journey would move that decision
/// into the client where it cannot be checked.
nonisolated struct ConfirmRecord: Encodable, Sendable {
    let kind: String
    let mode: String?
    let originCity: String?
    /// Sent back alongside the city: a code identifies one airport or station, a city
    /// name can mean several, and the parser already worked this out.
    let originCode: String?
    let destinationCity: String?
    let destinationCode: String?
    let departureLocal: String?
    let arrivalLocal: String?
    let property: String?
    let checkIn: String?
    let checkOut: String?
    let carrier: String?
    let serviceCode: String?
    /// Carried back for the same reason the codes are: the parser already read these off
    /// the document, and dropping them here would silently lose what it found.
    let cabinClass: String?
    let fareBrand: String?
    let aircraftRegistration: String?
    let roomType: String?

    init(from draft: DraftRecordDTO) {
        kind = draft.kind
        mode = draft.mode
        originCity = draft.originCity
        originCode = draft.originCode
        destinationCity = draft.destinationCity
        destinationCode = draft.destinationCode
        departureLocal = draft.departureLocal
        arrivalLocal = draft.arrivalLocal
        property = draft.property
        checkIn = draft.checkIn
        checkOut = draft.checkOut
        carrier = draft.carrier
        serviceCode = draft.serviceCode
        cabinClass = draft.cabinClass
        fareBrand = draft.fareBrand
        aircraftRegistration = draft.aircraftRegistration
        roomType = draft.roomType
    }
}

nonisolated struct ConfirmTotal: Encodable, Sendable {
    let amountMinor: Int
    let currency: String
    let paidOn: String
}

nonisolated struct ConfirmImportBody: Encodable, Sendable {
    let records: [ConfirmRecord]
    let journeyTitle: String?
    /// Sent only when the person has seen it. The parser proposes a price; it becomes a
    /// fact in the archive when they agree, exactly like every other field on that screen.
    let total: ConfirmTotal?
}

nonisolated struct ConfirmImportResponse: Decodable, Sendable {
    let id: String
    let state: String
    let replayed: Bool
}

// MARK: - Display

nonisolated extension DraftRecordDTO {
    /// `2026-09-27T07:15` as the document wrote it, rendered for reading.
    ///
    /// Parsed with a fixed, zone-free calendar so the string is shown exactly as the
    /// ticket says it. Formatting it through the device's zone would move 07:15 to 09:15
    /// for a reader in another country, which is precisely the bug this avoids.
    static func readableLocalTime(_ value: String?) -> String? {
        guard let value else { return nil }
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = TimeZone(secondsFromGMT: 0)
        parser.dateFormat = "yyyy-MM-dd'T'HH:mm"
        guard let date = parser.date(from: value) else { return value }

        let out = DateFormatter()
        out.locale = .autoupdatingCurrent
        out.timeZone = TimeZone(secondsFromGMT: 0)
        out.setLocalizedDateFormatFromTemplate("d MMM HH:mm")
        return out.string(from: date)
    }

    var readableDeparture: String? { Self.readableLocalTime(departureLocal) }
    var readableArrival: String? { Self.readableLocalTime(arrivalLocal) }

    /// A one-line summary for a card: "IST to EDI" or the hotel's name.
    var headline: String {
        if isStay { return property ?? destinationCity ?? "Stay" }
        let from = originCode ?? originCity ?? "?"
        let to = destinationCode ?? destinationCity ?? "?"
        return "\(from) to \(to)"
    }

    var subhead: String? {
        if isStay {
            guard let city = destinationCity ?? originCity else { return nil }
            return city
        }
        return [carrier, serviceCode].compactMap { $0 }.joined(separator: " ")
    }

    /// "Business · TC-LTA" — what the document said about how you travelled.
    var classLine: String? {
        let parts = isStay
            ? [roomType]
            : [cabinClass.map(readableClass), fareBrand, aircraftRegistration]
        let present = parts.compactMap { $0 }.filter { !$0.isEmpty }
        return present.isEmpty ? nil : present.joined(separator: " · ")
    }

    private func readableClass(_ wire: String) -> String {
        switch wire {
        case "premium_economy": "Premium Economy"
        default: wire.prefix(1).uppercased() + wire.dropFirst()
        }
    }
}
