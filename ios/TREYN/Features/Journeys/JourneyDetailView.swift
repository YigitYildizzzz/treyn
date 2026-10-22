import SwiftUI

struct JourneyDetailView: View {
    /// The journey as it was when this screen opened.
    ///
    /// Kept only as a fallback. The screen reads the live one out of the archive instead,
    /// because editing a record reloads the archive and a view holding a value captured at
    /// navigation time never sees the change — it shows the old record back to the person
    /// who just corrected it, which reads as the save having failed.
    let journey: Journey

    @Environment(Archive.self) private var archive

    @Environment(AppSession.self) private var appSession
    @State private var editing: JourneyItem?
    @State private var pricing: JourneyItem?
    /// Loaded here, not inside the section: a section with nothing in it yet is not drawn,
    /// and what is not drawn never starts loading — which is how the missing legs stayed
    /// missing from this screen.
    @State private var gaps: [GapDTO] = []

    private var live: Journey {
        archive.journeys.first { $0.id == journey.id } ?? journey
    }

    private var orderedItems: [JourneyItem] {
        live.items.sorted { $0.timelinePosition < $1.timelinePosition }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                header
                // Where "Same trip?" lands: the question, next to the trip it is about.
                ForEach(archive.mergeSuggestions.filter {
                    $0.first.id == live.id.uuidString.lowercased() || $0.second.id == live.id.uuidString.lowercased()
                }) { suggestion in
                    MergeSuggestionCard(suggestion: suggestion)
                }
                // A trip still to come with a leg missing: that is the first thing to sort
                // out, so it goes above the itinerary, where "Forgot a leg?" lands.
                if live.isUpcoming, !gaps.isEmpty { GapSection(journey: live, gaps: gaps, reload: loadGaps) }
                timeline
                if live.isUpcoming, let note = live.note { noteCard(note) }
                // Above the cost and the provenance: an incomplete trip is a more urgent
                // thing to tell somebody than what the complete part of it cost.
                if !live.isUpcoming, !gaps.isEmpty { GapSection(journey: live, gaps: gaps, reload: loadGaps) }
                cost
                provenance
                sharing
                // At the very end, after the itinerary it looks back on: testers wanted the
                // trip itself first, and the question reads as a last word on it.
                if !live.isUpcoming { ReviewSection(journey: live) }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .pageBackground()
        .scrollIndicators(.hidden)
        // Again whenever the trip changes: a leg added or moved can open or close a gap.
        .task(id: live) { await loadGaps() }
        .animation(.snappy(duration: 0.2), value: gaps)
        .sheet(item: $editing) { item in
            EditRecordView(item: item)
        }
        .sheet(item: $pricing) { item in
            EditPriceView(item: item)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                // Sharing and document download are not built. A menu that lists them
                // and does nothing is worse than one that does not mention them: the
                // first reads as broken, the second as unfinished, and only one of those
                // is true.
                Menu {
                    Button("Edit first record", systemImage: "pencil") {
                        editing = orderedItems.first
                    }
                    .disabled(orderedItems.isEmpty)
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .tint(Palette.navy)
            }
        }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            if live.isUpcoming {
                HStack(spacing: Space.s) {
                    Text("Upcoming").treynEyebrow(Palette.navy)
                    Circle().fill(Palette.inkTertiary).frame(width: 3, height: 3)
                    Text(Fmt.countdown(to: live.start)).treynEyebrow(Palette.inkSecondary)
                }
            }

            Text(live.title)
                .font(Type.display)
                .foregroundStyle(Palette.ink)
                .treynDisplayTracking()
                .fixedSize(horizontal: false, vertical: true)

            Text(live.dates)
                .font(Type.figure)
                .foregroundStyle(Palette.inkSecondary)

            HStack(spacing: Space.s) {
                ForEach(live.modes) { mode in
                    HStack(spacing: 4) {
                        Image(systemName: mode.symbol)
                            .font(.system(size: 10, weight: .semibold))
                        Text("\(count(of: mode))")
                            .font(Type.figureSmall)
                    }
                    .foregroundStyle(Palette.mode(mode))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Palette.mode(mode).opacity(0.10)))
                }

                if live.nights > 0 {
                    Text("\(live.nights) nights")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
            }
            .padding(.top, Space.xs)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Space.s)
    }

    private func count(of mode: TransportMode) -> Int {
        orderedItems.filter { $0.mode == mode }.count
    }

    // MARK: Timeline

    private var timeline: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Itinerary", trailing: "\(orderedItems.count) records")

            VStack(spacing: 0) {
                ForEach(Array(orderedItems.enumerated()), id: \.element.id) { index, item in
                    // The record itself is the way in to correcting it. A pencil buried in
                    // a menu means somebody who spots a wrong arrival has to go looking for
                    // permission to fix what is right in front of them.
                    Button {
                        editing = item
                    } label: {
                        TimelineRow(
                            item: item,
                            isLast: index == orderedItems.count - 1
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens this record for editing")
                }
            }
        }
    }

    // MARK: What it cost

    /// One block per record, because a price belongs to the thing that was bought.
    ///
    /// A return ticket is one charge across two flights, which the server models properly;
    /// the app shows it on each and says which other records it covers, rather than
    /// splitting a fare it has no basis for splitting.
    private var cost: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            ForEach(orderedItems) { item in
                PriceSection(payment: item.payment) { pricing = item }
            }
            if let total = live.total, showsTripTotal(total) {
                TripTotalRow(total: total)
            }
        }
    }

    /// A total is worth a line only when it adds something the individual prices do not.
    ///
    /// One priced record already shows its own amount; repeating it as "trip total" is the
    /// same number twice. Two or more — or money in more than one currency — is where the
    /// sum starts saying something the eye cannot do at a glance.
    private func showsTripTotal(_ total: TripSpendDTO) -> Bool {
        let priced = orderedItems.filter { $0.payment != nil }
        let distinctPayments = Set(priced.compactMap { $0.payment?.id })
        return total.hasAnything && distinctPayments.count >= 2
    }

    /// Silent on failure: a gap nobody is told about is a feature that did not run, not a
    /// broken screen. The journey itself is unaffected.
    private func loadGaps() async {
        gaps = (try? await appSession.client.gaps(journeyId: live.id.uuidString))?.gaps ?? []
    }

    // MARK: Note

    private func noteCard(_ note: String) -> some View {
        VStack(alignment: .leading, spacing: Space.s) {
            SectionHeader(title: "Your note")
            Text(note)
                .font(Type.body)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Space.l)
                .background(
                    RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                        .fill(Palette.sunken)
                )
        }
    }

    // MARK: Provenance
    //
    // Where each record came from. Tucked into a disclosure group rather than pushed at
    // the user: most people never need it, and the ones who do need it *really* need it.

    private var provenance: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Where these came from")

            VStack(spacing: 0) {
                ForEach(Array(orderedItems.enumerated()), id: \.element.id) { index, item in
                    HStack(spacing: Space.m) {
                        Image(systemName: item.source.symbol)
                            .font(.system(size: 12))
                            .foregroundStyle(Palette.inkTertiary)
                            .frame(width: 18)

                        Text(label(for: item))
                            .font(Type.callout)
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)

                        Spacer(minLength: Space.s)

                        EvidenceChip(level: item.evidence, source: item.source)
                    }
                    .padding(.vertical, Space.m)
                    .padding(.horizontal, Space.l)

                    // What the booking said before it was corrected. Shown rather than
                    // stored quietly: an archive where a place can be rewritten without
                    // trace is one where anybody can claim to have been anywhere, and
                    // the country count on the card rests on that not being true.
                    ForEach(item.amendments, id: \.self) { amendment in
                        HStack(alignment: .top, spacing: Space.m) {
                            Image(systemName: "pencil")
                                .font(.system(size: 10))
                                .foregroundStyle(Palette.inkTertiary)
                                .frame(width: 18)
                            Text(amendmentLine(amendment))
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkTertiary)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(.bottom, Space.m)
                        .padding(.horizontal, Space.l)
                    }

                    if index != orderedItems.count - 1 { Hairline(inset: Space.l) }
                }
            }
            .cardSurface()

            Text("A booking document isn't proof the journey happened. Your records keep that distinction.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// "Destination: was Edinburgh, you set Tokyo".
    private func amendmentLine(_ amendment: AmendmentDTO) -> String {
        let was = amendment.previousValue ?? "not set"
        let now = amendment.newValue ?? "not set"
        return "\(amendment.readableField): was \(was), you set \(now)"
    }

    private func label(for item: JourneyItem) -> String {
        switch item {
        case .segment(let s): "\(s.origin.shortLabel) → \(s.destination.shortLabel)"
        case .stay(let s):    s.property
        }
    }

    // MARK: Sharing

    private var sharing: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Sharing")

            HStack(spacing: Space.m) {
                Image(systemName: live.isShared ? "person.2.fill" : "lock.fill")
                    .font(.system(size: 15))
                    .foregroundStyle(live.isShared ? Palette.navy : Palette.inkSecondary)
                    .frame(width: 22)

                VStack(alignment: .leading, spacing: 1) {
                    Text(live.isShared ? "Anyone with the link" : "Only you")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text("Shared summaries leave out booking codes and personal details")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Spacer(minLength: 0)
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }
    }
}

// MARK: - Timeline row

/// One item on the rail. The rail line is drawn by the row itself and stretched to the
/// row's height, so the connector always meets the next glyph regardless of how tall the
/// content grows at large Dynamic Type sizes.
private struct TimelineRow: View {
    let item: JourneyItem
    let isLast: Bool

    var body: some View {
        HStack(alignment: .top, spacing: Space.m) {
            VStack(spacing: 0) {
                ModeGlyph(mode: item.mode, size: 30)
                if !isLast {
                    Rectangle()
                        .fill(Palette.rule)
                        .frame(width: 1.5)
                        .frame(maxHeight: .infinity)
                        .padding(.vertical, 3)
                }
            }
            .frame(width: 30)

            content
                .padding(.bottom, isLast ? 0 : Space.l)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var content: some View {
        switch item {
        case .segment(let segment): SegmentContent(segment: segment)
        case .stay(let stay):       StayContent(stay: stay)
        }
    }
}

private struct SegmentContent: View {
    let segment: Segment

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .firstTextBaseline) {
                Text(Fmt.dayMonth(segment.departure, in: segment.departureTimezone))
                    .font(Type.figureSmall)
                    .foregroundStyle(Palette.inkSecondary)
                Spacer()
                if !segment.uncertainFields.isEmpty {
                    NeedsReviewBadge(count: segment.uncertainFields.count)
                }
            }

            // Departure and arrival as two aligned rows. Tabular figures mean the times
            // line up on the colon, which is most of why a schedule reads as trustworthy.
            VStack(alignment: .leading, spacing: Space.s) {
                endpoint(time: segment.departure,
                         scheduled: segment.scheduledDeparture,
                         place: segment.origin,
                         timezone: segment.departureTimezone)

                HStack(spacing: Space.s) {
                    // A duration between two guessed times is a third guess; it is not shown.
                    Text(guessed ? String(localized: "Times to confirm") : Fmt.duration(segment.duration))
                        .font(Type.caption)
                        .foregroundStyle(guessed ? Palette.unverified : Palette.inkTertiary)
                        .padding(.leading, 62)
                    if segment.didRunLate {
                        Text("Arrived late")
                            .font(Type.caption)
                            .foregroundStyle(Palette.unverified)
                    }
                }

                endpoint(time: segment.arrival,
                         scheduled: segment.scheduledArrival,
                         place: segment.destination,
                         timezone: segment.arrivalTimezone)
            }

            HStack(spacing: Space.s) {
                Text(segment.carrier)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                if let code = segment.serviceCode {
                    Text(code)
                        .font(Type.code)
                        .foregroundStyle(Palette.ink)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(Palette.sunken)
                        )
                }
                if let cabin = CabinClass(wire: segment.cabinClass) {
                    ClassBadge(cabin: cabin, brand: segment.fareBrand)
                }
                Spacer(minLength: 0)
                // The aircraft, not the route. TK1343 is flown by a different machine
                // every week, and which one you were on is the kind of detail that is
                // gone for ever the moment the email is.
                if let registration = segment.aircraftRegistration {
                    Text(registration)
                        .font(Type.code)
                        .foregroundStyle(Palette.inkTertiary)
                }
            }
            // Under the class: where in it the person sat.
            if let seatLine = segment.seatLine {
                Label(seatLine, systemImage: "carseat.right")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(radius: Radius.medium)
    }

    private var guessed: Bool { segment.timesGuessed == true }

    private func endpoint(
        time: Date, scheduled: Date, place: Place, timezone: String?,
    ) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            VStack(alignment: .leading, spacing: 0) {
                // "≈" and amber for a time nobody gave, as the review markers use; squeezed
                // to fit the column only then, so real times keep their size.
                Group {
                    if guessed {
                        Text("≈\(Fmt.time(time, in: timezone))")
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                    } else {
                        Text(Fmt.time(time, in: timezone))
                    }
                }
                .font(Type.figure)
                .foregroundStyle(guessed ? Palette.unverified : Palette.ink)
                // Show the scheduled time struck through only when reality differed.
                if abs(time.timeIntervalSince(scheduled)) > 300 {
                    Text(Fmt.time(scheduled, in: timezone))
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .strikethrough()
                }
            }
            .frame(width: 50, alignment: .leading)

            VStack(alignment: .leading, spacing: 0) {
                Text(place.city)
                    .font(Type.place)
                    .foregroundStyle(Palette.ink)
                HStack(spacing: Space.xs) {
                    if let station = place.station {
                        Text(station)
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                    } else if let code = place.code {
                        Text(code)
                            .font(Type.code)
                            .foregroundStyle(Palette.inkTertiary)
                    }
                    // Shown only when this end is in a different zone from the reader, so
                    // the time above is not quietly mistaken for their own clock.
                    if let zone = Fmt.zoneAbbreviation(timezone, at: time) {
                        Text(zone)
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkTertiary)
                    }
                }
            }

            Spacer(minLength: 0)
        }
    }
}

private struct StayContent: View {
    let stay: Stay

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(stay.nights) nights")
                    .font(Type.figureSmall)
                    .foregroundStyle(Palette.inkSecondary)
                Spacer()
                if !stay.uncertainFields.isEmpty {
                    NeedsReviewBadge(count: stay.uncertainFields.count)
                }
            }

            Text(stay.property)
                .font(Type.place)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)

            if let room = stay.roomType {
                Text(room)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: Space.s) {
                Text(Fmt.stayDay(stay.checkIn))
                Image(systemName: "arrow.right")
                    .font(.system(size: 8, weight: .semibold))
                Text(Fmt.stayDay(stay.checkOut))
                Text("·").foregroundStyle(Palette.inkTertiary)
                Text(stay.place.city)
            }
            .font(Type.caption)
            .foregroundStyle(Palette.inkSecondary)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(radius: Radius.medium)
    }
}

#Preview {
    NavigationStack {
        JourneyDetailView(journey: SampleData.upcomingParis)
    }
    .environment(Archive())
}

/// How you travelled, on the record it belongs to.
///
/// Tinted only for a class somebody chose and paid more for. Badging economy would put a
/// mark on nearly every record, which reads the same as marking nothing at all.
private struct ClassBadge: View {
    let cabin: CabinClass
    let brand: String?

    var body: some View {
        HStack(spacing: 4) {
            Text(cabin.displayName)
                .font(Type.caption)
                .foregroundStyle(cabin.isPremium ? Palette.brass : Palette.inkSecondary)
            // The airline's own name for the fare, where it differs from the class it
            // maps onto. "Business · Business Flex" says the same thing twice.
            if let brand, !brand.isEmpty,
               brand.compare(cabin.displayName, options: .caseInsensitive) != .orderedSame {
                Text(brand)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(
            RoundedRectangle(cornerRadius: 4, style: .continuous)
                .fill(cabin.isPremium ? Palette.brass.opacity(0.12) : Palette.sunken)
        )
    }
}

/// What the whole trip cost, in the person's own money.
///
/// Every payment converted at the rate on the day it was paid, then added — so a lira
/// flight and a euro hotel make one honest figure rather than two currencies side by side.
private struct TripTotalRow: View {
    let total: TripSpendDTO

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("Trip total")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                Spacer()
                if let then = total.then {
                    Text(then.formatted)
                        .font(Type.figure)
                        .foregroundStyle(Palette.ink)
                }
            }
            if let then = total.then, let now = total.now, now.amountMinor != then.amountMinor {
                // The gap is the point. For anybody paid in a currency that moves, it is the
                // one number no booking or bank statement will ever show them.
                Text("Worth \(now.formatted) at today's rates")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
            ForEach(total.miles, id: \.self) { entry in
                Text("Plus \(entry.formatted)")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.sunken)
        )
    }
}
