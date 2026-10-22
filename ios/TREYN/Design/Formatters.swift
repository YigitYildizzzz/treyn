import Foundation

/// Formatting helpers.
///
/// Everything here is in the app's language, English, shaped by the phone's region: a
/// phone in Türkiye or Germany reads "18 Oct 2026", one in the United States "Oct 18, 2026",
/// each with its own clock — without a single branch in this file beyond `appLocale`.
///
/// The rule this enforces: never hand-assemble a date, a duration or a number out of string
/// pieces. Every one of those is a solved, locale-aware system format style, and hand-rolling
/// them is how an app ends up reading as a translation of a Turkish app rather than as an app.
nonisolated enum Fmt {

    private static var locale: Locale { appLocale }

    /// English, in the phone's region, with the day where the person expects it.
    ///
    /// The phone's own locale is not enough. An app that speaks only English runs on a
    /// Turkish phone as "English (Türkiye)", and with no English of Türkiye to draw on every
    /// format falls back to American: "November 14, 2026", month first, for somebody who
    /// reads the day first. So the order comes from how the person reads a date in their
    /// own language and region — day first gets British English ("14 Nov 2026"), month
    /// first American — and the region rides along for the week's first day and the clock.
    static let appLocale: Locale = {
        let device = Locale.autoupdatingCurrent
        guard let region = device.region else { return device }
        var own = Locale.Components(identifier: Locale.preferredLanguages.first ?? device.identifier)
        own.region = region
        let pattern = DateFormatter.dateFormat(fromTemplate: "yMMMd", options: 0, locale: Locale(components: own)) ?? ""
        let dayFirst = (pattern.firstIndex(of: "d") ?? pattern.endIndex) < (pattern.firstIndex(of: "M") ?? pattern.endIndex)

        var components = Locale.Components(identifier: dayFirst ? "en_GB" : "en_US")
        components.region = region
        components.hourCycle = device.hourCycle
        components.firstDayOfWeek = device.firstDayOfWeek
        // Kilometres or miles as the phone is set, including a choice that differs from
        // the region's — somebody in Türkiye who reads miles gets miles.
        components.measurementSystem = device.measurementSystem
        return Locale(components: components)
    }()

    /// Whether distances read in miles here: the phone set to US or UK units. The UK
    /// measures plenty in metric, but never the road between two cities.
    static var usesMiles: Bool { appLocale.measurementSystem != .metric }

    static let kilometresPerMile = 1.609344

    private static var calendar: Calendar {
        var c = Calendar.autoupdatingCurrent
        c.locale = appLocale
        return c
    }

    /// The language the person set their phone to, as a code: "tr", "en".
    ///
    /// Not the app's: the app speaks English everywhere, but a name is cased by the rules
    /// of the person who owns it, and a Turkish phone running an English app is still
    /// carried by somebody whose Ali is ALİ.
    static var personLanguage: String? {
        Locale.preferredLanguages.first.flatMap { Locale(identifier: $0).language.languageCode?.identifier }
    }

    /// A name as the membership card prints it: in capitals, by the rules of its language.
    ///
    /// Turkish dots its capital i — Ali is ALİ, Yiğit is YİĞİT — so a phone set to Turkish
    /// or Azerbaijani, or a name with a letter only those use, is cased that way. The server
    /// prints the Wallet pass by the same rule from the language sent with the name.
    static func printedName(_ name: String) -> String {
        let language = personLanguage
        let dotted = language == "tr" || language == "az" || name.contains { "ğĞşŞıİ".contains($0) }
        return name.uppercased(with: Locale(identifier: dotted ? "tr_TR" : "en_US_POSIX"))
    }

    /// "09:15" / "9:15 AM" — follows the device's 12/24-hour setting.
    static func time(_ date: Date) -> String {
        date.formatted(.dateTime.hour().minute().locale(locale))
    }

    /// The same, rendered where it happens.
    ///
    /// A flight lands at 09:45 in Edinburgh. Shown to a reader in Istanbul without its
    /// zone that becomes 11:45 — the same instant, and not a time anybody on the flight
    /// will ever see. An unknown or unrecognised zone falls back to the device rather
    /// than showing nothing, because a time in the wrong zone is still more use than a
    /// blank.
    static func time(_ date: Date, in timeZone: String?) -> String {
        guard let timeZone, let zone = TimeZone(identifier: timeZone) else {
            return time(date)
        }
        var style = Date.FormatStyle.dateTime.hour().minute().locale(locale)
        style.timeZone = zone
        return date.formatted(style)
    }

    /// Where a time is being shown, when that is not where the reader is.
    ///
    /// Returns nil when the zone matches the device's, so a domestic trip is not
    /// annotated with the reader's own city.
    static func zoneAbbreviation(_ timeZone: String?, at date: Date) -> String? {
        guard let timeZone, let zone = TimeZone(identifier: timeZone) else { return nil }
        guard zone.secondsFromGMT(for: date) != TimeZone.autoupdatingCurrent.secondsFromGMT(for: date)
        else { return nil }
        return zone.abbreviation(for: date)
    }

    /// Gregorian whatever the device uses, in the device's zone.
    ///
    /// Gregorian because a calendar day crosses the wire as "2026-09-22", and a phone set
    /// to the Buddhist calendar would otherwise send the year 2569. The device's zone
    /// because the day somebody means is the day on their wall — at 00:30 in Istanbul it
    /// is already the 22nd, while UTC still says the 21st.
    private static var gregorian: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .autoupdatingCurrent
        return c
    }

    /// "2026-09-22": a calendar day as the server stores it, for the day it is here.
    static func isoDay(_ date: Date) -> String {
        let parts = gregorian.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// "2026-11-02T07:15": the wall time a picker shows, for a record typed in by hand.
    ///
    /// Only the clock face is sent, never an instant. Somebody entering an Edinburgh
    /// departure from Istanbul picks the time printed on the ticket, and the server places
    /// it in Edinburgh's zone — converting through this device's zone would move it.
    static func isoLocalMinute(_ date: Date) -> String {
        let p = gregorian.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return String(
            format: "%04d-%02d-%02dT%02d:%02d",
            p.year ?? 0, p.month ?? 0, p.day ?? 0, p.hour ?? 0, p.minute ?? 0,
        )
    }

    /// The reverse of `isoLocalMinute`: "2026-11-02T07:15" as that clock face on this
    /// device, for a picker to show. Nil for anything else.
    static func localMinute(fromISO iso: String) -> Date? {
        let parts = iso.split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
        guard parts.count >= 5 else { return nil }
        return gregorian.date(from: DateComponents(
            year: parts[0], month: parts[1], day: parts[2], hour: parts[3], minute: parts[4],
        ))
    }

    /// The reverse: "2026-09-22" as the start of that day here.
    ///
    /// Never parsed as UTC midnight. West of Greenwich, UTC midnight on the 22nd is still
    /// the 21st locally, so the day was shown one early — and a date picker opened on it
    /// saved it back one early, moving the payment's exchange rate with it.
    static func day(fromISO iso: String) -> Date? {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// "18 Oct" / "18 Eki" / "10月18日"
    static func dayMonth(_ date: Date) -> String {
        date.formatted(.dateTime.day().month(.abbreviated).locale(locale))
    }

    /// The day as it was where it happened: a 00:40 departure from Istanbul is on the 28th
    /// there, whatever day it was for the reader. Same fallback as `time(_:in:)`.
    static func dayMonth(_ date: Date, in timeZone: String?) -> String {
        guard let timeZone, let zone = TimeZone(identifier: timeZone) else { return dayMonth(date) }
        var style = Date.FormatStyle.dateTime.day().month(.abbreviated).locale(locale)
        style.timeZone = zone
        return date.formatted(style)
    }

    /// A stay's check-in or check-out day. Stays are calendar days, which the archive keeps
    /// as midnight UTC; shown in the reader's zone, anybody west of Greenwich would see
    /// every hotel booked for the day before.
    static func stayDay(_ date: Date) -> String {
        dayMonth(date, in: "UTC")
    }

    /// "18 October 2026"
    static func fullDate(_ date: Date) -> String {
        date.formatted(.dateTime.day().month(.wide).year().locale(locale))
    }

    /// "October 2026"
    static func monthYear(_ date: Date) -> String {
        date.formatted(.dateTime.month(.wide).year().locale(locale))
    }

    /// "2026"
    static func year(_ date: Date) -> String {
        date.formatted(.dateTime.year().locale(locale))
    }

    /// "Sat"
    static func weekday(_ date: Date) -> String {
        date.formatted(.dateTime.weekday(.abbreviated).locale(locale))
    }

    /// The calendar day an instant fell on where it happened, kept as midnight UTC — the way
    /// the archive keeps a stay's days. A 01:25 departure from Istanbul is on the 15th there,
    /// even for somebody reading in London, where it was still the 14th.
    static func wallDay(_ date: Date, in timeZone: String?) -> Date {
        var local = Calendar(identifier: .gregorian)
        local.timeZone = timeZone.flatMap(TimeZone.init(identifier:)) ?? .autoupdatingCurrent
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        return utc.date(from: local.dateComponents([.year, .month, .day], from: date)) ?? date
    }

    /// A range of days from `wallDay`, with the shared month and year collapsed:
    /// "18 – 24 October 2026". Read in UTC so they stay the days they were.
    ///
    /// Built from the system's own range style so the separator, the order of the parts and
    /// the collapsing rules all come from the locale rather than from a hardcoded en dash.
    static func dayRange(_ start: Date, _ end: Date) -> String {
        var style = Date.IntervalFormatStyle.interval.day().month(.wide).year().locale(locale)
        style.timeZone = TimeZone(identifier: "UTC")!
        return (start..<max(end, start)).formatted(style)
    }


    /// "2 hr 50 min" / "2 sa 50 dk" — zero units hidden, so a 45-minute leg isn't "0 hr 45 min".
    static func duration(_ interval: TimeInterval) -> String {
        Duration.seconds(max(interval, 0)).formatted(
            .units(allowed: [.hours, .minutes], width: .abbreviated, zeroValueUnits: .hide)
                .locale(locale)
        )
    }

    /// "in 31 days" / "31 gün sonra", and "tomorrow" / "today" where those read better.
    ///
    /// Measured start-of-day to start-of-day: a flight 20 hours away should say "tomorrow",
    /// not "in 20 hours", because what the traveller cares about is which day it is.
    static func countdown(to date: Date, from now: Date = .now) -> String {
        let cal = calendar
        let days = cal.dateComponents([.day],
                                      from: cal.startOfDay(for: now),
                                      to: cal.startOfDay(for: date)).day ?? 0
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = locale
        formatter.dateTimeStyle = .named
        formatter.unitsStyle = .full
        return formatter.localizedString(from: DateComponents(day: days))
    }

    /// Thousands-separated integers, grouped the way the device groups them.
    static func number(_ value: Int) -> String {
        value.formatted(.number.locale(locale))
    }

    /// A distance in the device's preferred units, rounded to a precision the underlying
    /// estimate actually supports. A great-circle figure given to the metre would be a lie
    /// dressed up as precision, so it rounds to the nearest 10.
    static func distance(kilometres: Double) -> String {
        let km = max(kilometres, 0)
        // Converted here rather than left to a usage: "road" turns a short leg into feet.
        let measurement = usesMiles
            ? Measurement(value: km / kilometresPerMile, unit: UnitLength.miles)
            : Measurement(value: km, unit: UnitLength.kilometers)
        return measurement.formatted(
            .measurement(width: .abbreviated,
                         usage: .asProvided,
                         numberFormatStyle: .number.precision(.fractionLength(0)))
                .locale(locale)
        )
    }

    /// Masks a booking reference for display: "TK••••7Q". The full value stays server-side.
    static func maskedReference(_ reference: String) -> String {
        guard reference.count > 4 else { return String(repeating: "•", count: reference.count) }
        return "\(reference.prefix(2))••••\(reference.suffix(2))"
    }
}
