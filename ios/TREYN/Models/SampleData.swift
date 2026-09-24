import Foundation

/// Demo content.
///
/// Everything here is invented. It exists so the interface can be judged with a realistic
/// archive behind it — an empty travel app always looks better than a full one, which is
/// exactly why designing against empty state is a trap.
enum SampleData {

    // MARK: Places

    enum P {
        static let istanbul   = Place(city: "Istanbul", code: "IST", country: "Türkiye",    latitude: 41.2753, longitude: 28.7519)
        static let paris      = Place(city: "Paris",    code: "CDG", country: "France",     latitude: 49.0097, longitude: 2.5479)
        static let parisNord  = Place(city: "Paris",    code: "PNO", country: "France",     latitude: 48.8809, longitude: 2.3553)
        static let amsterdam  = Place(city: "Amsterdam",code: "AMS", country: "Netherlands",   latitude: 52.3105, longitude: 4.7683)
        static let amsCentral = Place(city: "Amsterdam",code: "ASD", country: "Netherlands",   latitude: 52.3791, longitude: 4.9003)
        static let berlin     = Place(city: "Berlin",   code: "BER", country: "Germany",    latitude: 52.5200, longitude: 13.4050)
        static let prague     = Place(city: "Prague",   code: "PRG", country: "Czechia",      latitude: 50.0755, longitude: 14.4378)
        static let lisbon     = Place(city: "Lisbon",   code: "LIS", country: "Portugal",   latitude: 38.7742, longitude: -9.1342)
        static let vienna     = Place(city: "Vienna",   code: "VIE", country: "Austria",  latitude: 48.2082, longitude: 16.3738)
        static let budapest   = Place(city: "Budapest", code: "BUD", country: "Hungary", latitude: 47.4979, longitude: 19.0402)
        static let zagreb     = Place(city: "Zagreb",   code: "ZAG", country: "Croatia",latitude: 45.8150, longitude: 15.9819)
        static let rome       = Place(city: "Rome",     code: "FCO", country: "Italy",     latitude: 41.8003, longitude: 12.2389)
        static let barcelona  = Place(city: "Barcelona",code: "BCN", country: "Spain",    latitude: 41.2974, longitude: 2.0833)
        static let munich     = Place(city: "Munich",   code: "MUC", country: "Germany",    latitude: 48.3538, longitude: 11.7861)
        static let zurich     = Place(city: "Zurich",   code: "ZRH", country: "Switzerland",    latitude: 47.4647, longitude: 8.5492)
        static let copenhagen = Place(city: "Copenhagen",code: "CPH",country: "Denmark",  latitude: 55.6180, longitude: 12.6508)
        static let milan      = Place(city: "Milan",    code: "MXP", country: "Italy",     latitude: 45.6306, longitude: 8.7281)
    }

    // MARK: Journeys

    static let journeys: [Journey] = [
        upcomingParis,
        berlinPrague,
        lisbon,
        interrail,
        barcelona,
        copenhagen,
        rome,
        alpine
    ]

    /// The upcoming trip. Deliberately carries one item that still needs review, because
    /// that state is the one most likely to be designed badly and never looked at again.
    static let upcomingParis = Journey(
        title: "Paris and Amsterdam",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.paris,
                scheduledDeparture: date(2026, 10, 18, 9, 15),
                scheduledArrival:   date(2026, 10, 18, 12, 5),
                carrier: "Turkish Airlines", serviceCode: "TK 1827",
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .stay(Stay(
                property: "Hôtel des Grands Boulevards",
                place: P.parisNord,
                checkIn: date(2026, 10, 18), checkOut: date(2026, 10, 21),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .train,
                origin: P.parisNord, destination: P.amsCentral,
                scheduledDeparture: date(2026, 10, 21, 13, 25),
                scheduledArrival:   date(2026, 10, 21, 16, 52),
                carrier: "Eurostar", serviceCode: "9324",
                evidence: .documentSupported, source: .document,
                uncertainFields: ["seat"]
            )),
            .stay(Stay(
                property: "Hotel Casa Amsterdam",
                place: P.amsCentral,
                checkIn: date(2026, 10, 21), checkOut: date(2026, 10, 24),
                evidence: .selfReported, source: .manual
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.amsterdam, destination: P.istanbul,
                scheduledDeparture: date(2026, 10, 24, 18, 40),
                scheduledArrival:   date(2026, 10, 24, 23, 55),
                carrier: "Turkish Airlines", serviceCode: "TK 1952",
                evidence: .documentSupported, source: .forwardedEmail
            ))
        ]
    )

    static let berlinPrague = Journey(
        title: "Berlin to Prague",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.berlin,
                scheduledDeparture: date(2026, 3, 12, 7, 30),
                scheduledArrival:   date(2026, 3, 12, 9, 55),
                actualDeparture:    date(2026, 3, 12, 7, 52),
                actualArrival:      date(2026, 3, 12, 10, 21),
                carrier: "Pegasus", serviceCode: "PC 1231",
                evidence: .providerConfirmed, source: .connectedAccount
            )),
            .stay(Stay(
                property: "Michelberger Hotel", place: P.berlin,
                checkIn: date(2026, 3, 12), checkOut: date(2026, 3, 16),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .train,
                origin: P.berlin, destination: P.prague,
                scheduledDeparture: date(2026, 3, 16, 10, 34),
                scheduledArrival:   date(2026, 3, 16, 14, 42),
                carrier: "Deutsche Bahn", serviceCode: "EC 173",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Sir Nikolas", place: P.prague,
                checkIn: date(2026, 3, 16), checkOut: date(2026, 3, 19),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.prague, destination: P.istanbul,
                scheduledDeparture: date(2026, 3, 19, 16, 10),
                scheduledArrival:   date(2026, 3, 19, 20, 40),
                carrier: "Turkish Airlines", serviceCode: "TK 1770",
                evidence: .providerConfirmed, source: .connectedAccount
            ))
        ],
        note: "Morning train to Prague — sit on the right for the stretch along the Elbe."
    )

    static let lisbon = Journey(
        title: "Lisbon",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.lisbon,
                scheduledDeparture: date(2026, 1, 8, 8, 5),
                scheduledArrival:   date(2026, 1, 8, 12, 20),
                carrier: "TAP Air Portugal", serviceCode: "TP 1442",
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .stay(Stay(
                property: "Memmo Alfama", place: P.lisbon,
                checkIn: date(2026, 1, 8), checkOut: date(2026, 1, 14),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.lisbon, destination: P.istanbul,
                scheduledDeparture: date(2026, 1, 14, 14, 30),
                scheduledArrival:   date(2026, 1, 14, 22, 15),
                carrier: "TAP Air Portugal", serviceCode: "TP 1443",
                evidence: .documentSupported, source: .forwardedEmail
            ))
        ]
    )

    /// The journey that shows off multi-modal: four countries, mostly rail.
    static let interrail = Journey(
        title: "Central Europe by rail",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.vienna,
                scheduledDeparture: date(2025, 8, 3, 6, 45),
                scheduledArrival:   date(2025, 8, 3, 8, 20),
                carrier: "Austrian Airlines", serviceCode: "OS 790",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Hotel Altstadt Vienna", place: P.vienna,
                checkIn: date(2025, 8, 3), checkOut: date(2025, 8, 6),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .train,
                origin: P.vienna, destination: P.budapest,
                scheduledDeparture: date(2025, 8, 6, 9, 40),
                scheduledArrival:   date(2025, 8, 6, 12, 19),
                carrier: "ÖBB Railjet", serviceCode: "RJ 61",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Brody House", place: P.budapest,
                checkIn: date(2025, 8, 6), checkOut: date(2025, 8, 10),
                evidence: .selfReported, source: .manual
            )),
            .segment(Segment(
                mode: .train,
                origin: P.budapest, destination: P.zagreb,
                scheduledDeparture: date(2025, 8, 10, 8, 10),
                scheduledArrival:   date(2025, 8, 10, 14, 35),
                actualDeparture:    date(2025, 8, 10, 8, 10),
                actualArrival:      date(2025, 8, 10, 15, 28),
                carrier: "MÁV", serviceCode: "IC 205",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Hotel Jägerhorn", place: P.zagreb,
                checkIn: date(2025, 8, 10), checkOut: date(2025, 8, 13),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.zagreb, destination: P.istanbul,
                scheduledDeparture: date(2025, 8, 13, 17, 25),
                scheduledArrival:   date(2025, 8, 13, 20, 50),
                carrier: "Croatia Airlines", serviceCode: "OU 462",
                evidence: .documentSupported, source: .document
            ))
        ],
        note: "The Budapest–Zagreb leg ran about an hour late. Allow for it when planning a connection."
    )

    static let barcelona = Journey(
        title: "Barcelona",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.barcelona,
                scheduledDeparture: date(2025, 11, 14, 10, 20),
                scheduledArrival:   date(2025, 11, 14, 13, 55),
                carrier: "Turkish Airlines", serviceCode: "TK 1853",
                evidence: .providerConfirmed, source: .connectedAccount
            )),
            .stay(Stay(
                property: "Casa Bonay", place: P.barcelona,
                checkIn: date(2025, 11, 14), checkOut: date(2025, 11, 19),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.barcelona, destination: P.istanbul,
                scheduledDeparture: date(2025, 11, 19, 15, 10),
                scheduledArrival:   date(2025, 11, 19, 20, 25),
                carrier: "Turkish Airlines", serviceCode: "TK 1854",
                evidence: .providerConfirmed, source: .connectedAccount
            ))
        ]
    )

    static let copenhagen = Journey(
        title: "Copenhagen",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.copenhagen,
                scheduledDeparture: date(2025, 6, 5, 9, 0),
                scheduledArrival:   date(2025, 6, 5, 11, 45),
                carrier: "SAS", serviceCode: "SK 1898",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Hotel Sanders", place: P.copenhagen,
                checkIn: date(2025, 6, 5), checkOut: date(2025, 6, 9),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.copenhagen, destination: P.istanbul,
                scheduledDeparture: date(2025, 6, 9, 13, 20),
                scheduledArrival:   date(2025, 6, 9, 18, 5),
                carrier: "SAS", serviceCode: "SK 1899",
                evidence: .documentSupported, source: .document
            ))
        ]
    )

    static let rome = Journey(
        title: "Rome",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.rome,
                scheduledDeparture: date(2025, 4, 18, 11, 30),
                scheduledArrival:   date(2025, 4, 18, 13, 20),
                carrier: "ITA Airways", serviceCode: "AZ 721",
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .stay(Stay(
                property: "G-Rough", place: P.rome,
                checkIn: date(2025, 4, 18), checkOut: date(2025, 4, 22),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.rome, destination: P.istanbul,
                scheduledDeparture: date(2025, 4, 22, 14, 45),
                scheduledArrival:   date(2025, 4, 22, 18, 30),
                carrier: "ITA Airways", serviceCode: "AZ 722",
                evidence: .documentSupported, source: .forwardedEmail
            ))
        ]
    )

    static let alpine = Journey(
        title: "Munich and Zurich",
        items: [
            .segment(Segment(
                mode: .flight,
                origin: P.istanbul, destination: P.munich,
                scheduledDeparture: date(2025, 2, 6, 8, 15),
                scheduledArrival:   date(2025, 2, 6, 10, 5),
                carrier: "Lufthansa", serviceCode: "LH 1303",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "Flushing Meadows", place: P.munich,
                checkIn: date(2025, 2, 6), checkOut: date(2025, 2, 9),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .train,
                origin: P.munich, destination: P.zurich,
                scheduledDeparture: date(2025, 2, 9, 11, 27),
                scheduledArrival:   date(2025, 2, 9, 15, 3),
                carrier: "SBB / DB", serviceCode: "EC 193",
                evidence: .documentSupported, source: .document
            )),
            .stay(Stay(
                property: "25hours Zürich West", place: P.zurich,
                checkIn: date(2025, 2, 9), checkOut: date(2025, 2, 12),
                evidence: .documentSupported, source: .forwardedEmail
            )),
            .segment(Segment(
                mode: .flight,
                origin: P.zurich, destination: P.istanbul,
                scheduledDeparture: date(2025, 2, 12, 16, 50),
                scheduledArrival:   date(2025, 2, 12, 21, 10),
                carrier: "Swiss", serviceCode: "LX 1409",
                evidence: .documentSupported, source: .document
            ))
        ]
    )

    // MARK: A draft mid-import
    //
    // The parser's output before the user has confirmed it. Two fields are flagged: this
    // is the screen where trust is either earned or lost.

    static let pendingDraft = Segment(
        mode: .train,
        origin: P.milan, destination: P.zurich,
        scheduledDeparture: date(2026, 11, 3, 8, 23),
        scheduledArrival:   date(2026, 11, 3, 11, 40),
        carrier: "Trenitalia / SBB", serviceCode: "EC 314",
        evidence: .documentSupported, source: .document,
        uncertainFields: ["arrival", "carrier"]
    )

    // MARK: Helpers

    static func date(_ y: Int, _ m: Int, _ d: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
        var components = DateComponents()
        components.year = y; components.month = m; components.day = d
        components.hour = hour; components.minute = minute
        return Calendar.current.date(from: components) ?? .now
    }
}
