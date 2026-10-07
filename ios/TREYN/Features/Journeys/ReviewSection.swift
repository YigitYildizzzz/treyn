import SwiftUI

/// How the trip was: the trip, the stay and the travel, a few stars each, and a note.
///
/// Shown once a trip is over, at the top of it, which is where the morning-after
/// notification lands. Each rating stands alone — a perfect city reached by a miserable
/// night bus is two different answers — and a trip with no hotel is not asked about one.
/// The note is a diary entry: nobody else sees it.
struct ReviewSection: View {
    let journey: Journey

    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var editing = false
    @State private var trip: Int?
    @State private var stay: Int?
    @State private var travel: Int?
    @State private var note = ""
    @State private var saving = false
    @State private var message: String?

    private var hasStay: Bool {
        journey.items.contains { if case .stay = $0 { true } else { false } }
    }

    private var hasTravel: Bool {
        journey.items.contains { if case .segment = $0 { true } else { false } }
    }

    private var trimmedNote: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Something to keep, or an existing review to take back.
    private var canSave: Bool {
        !saving && (trip != nil || stay != nil || travel != nil || !trimmedNote.isEmpty || journey.review != nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "How was it?")
            Group {
                if editing || journey.review == nil { form } else { summary }
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }
        .onAppear(perform: fill)
        .onChange(of: journey.review) { fill() }
    }

    // MARK: Asking

    private var form: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("A few stars and a note, for you alone.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkSecondary)

            stars("The trip", $trip)
            if hasStay { stars("The stay", $stay) }
            if hasTravel { stars("The travel", $travel) }

            TextField(
                "",
                text: $note,
                prompt: Text("What you want to remember").foregroundStyle(Palette.inkTertiary),
                axis: .vertical,
            )
            .lineLimit(3...8)
            .font(Type.body)
            .padding(Space.m)
            .background(Palette.paper, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .stroke(Palette.rule, lineWidth: 1)
            )

            if let message {
                Text(message)
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: Space.m) {
                if journey.review != nil {
                    Button("Cancel") {
                        fill()
                        editing = false
                    }
                    .buttonStyle(SecondaryButtonStyle())
                }
                Button {
                    Task { await save() }
                } label: {
                    HStack(spacing: Space.s) {
                        if saving { ProgressView().controlSize(.small).tint(.white) }
                        Text("Save")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .opacity(canSave ? 1 : 0.45)
                .disabled(!canSave)
            }
        }
    }

    // MARK: Answered

    private var summary: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            if let value = journey.review?.trip { shown("The trip", value) }
            if let value = journey.review?.stay { shown("The stay", value) }
            if let value = journey.review?.travel { shown("The travel", value) }
            if let note = journey.note, !note.isEmpty {
                Text(note)
                    .font(Type.body)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button("Edit") { editing = true }
                .font(Type.callout)
                .tint(Palette.navy)
        }
    }

    // MARK: Stars

    /// Tapping the star already set clears the row: "not rated" has to be reachable.
    private func stars(_ label: LocalizedStringKey, _ value: Binding<Int?>) -> some View {
        HStack {
            Text(label)
                .font(Type.callout)
                .foregroundStyle(Palette.ink)
            Spacer(minLength: Space.s)
            HStack(spacing: 2) {
                ForEach(1...5, id: \.self) { n in
                    Button {
                        value.wrappedValue = value.wrappedValue == n ? nil : n
                    } label: {
                        star(filled: n <= (value.wrappedValue ?? 0), size: 22)
                            .frame(width: 34, height: 34)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue(value.wrappedValue.map { String(localized: "\($0) of 5") } ?? String(localized: "Not rated"))
            .accessibilityAdjustableAction { direction in
                let current = value.wrappedValue ?? 0
                switch direction {
                case .increment: value.wrappedValue = min(current + 1, 5)
                case .decrement: value.wrappedValue = current <= 1 ? nil : current - 1
                @unknown default: break
                }
            }
        }
    }

    private func shown(_ label: LocalizedStringKey, _ value: Int) -> some View {
        HStack {
            Text(label)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
            Spacer(minLength: Space.s)
            HStack(spacing: 2) {
                ForEach(1...5, id: \.self) { n in star(filled: n <= value, size: 15) }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(String(localized: "\(value) of 5"))
    }

    private func star(filled: Bool, size: CGFloat) -> some View {
        Image(systemName: filled ? "star.fill" : "star")
            .font(.system(size: size, weight: .regular))
            .foregroundStyle(filled ? Palette.brass : Palette.inkTertiary)
    }

    // MARK: Saving

    private func fill() {
        trip = journey.review?.trip
        stay = journey.review?.stay
        travel = journey.review?.travel
        note = journey.note ?? ""
    }

    private func save() async {
        saving = true
        message = nil
        defer { saving = false }
        let body = TripReviewBody(
            trip: trip,
            stay: hasStay ? stay : nil,
            travel: hasTravel ? travel : nil,
            note: trimmedNote.isEmpty ? nil : trimmedNote,
        )
        do throws(APIError) {
            _ = try await appSession.client.saveReview(journeyId: journey.id.uuidString, body)
            // The archive is the one copy every screen reads; the summary comes from it.
            await archive.load(using: appSession, force: true)
            editing = false
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }
}
