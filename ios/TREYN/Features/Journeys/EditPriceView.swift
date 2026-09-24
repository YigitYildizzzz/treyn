import SwiftUI

/// Recording what a record cost.
///
/// Cash, miles, or both — an award ticket with taxes paid in money is the normal shape of
/// a redemption, not an edge case. They are entered separately and stay separate.
///
/// The date is the day the card was charged, not the day of travel. That is the whole
/// reason the number survives: a ticket bought in January for a September flight was paid
/// for in January's money, and January's rate is the one that says what it cost.
struct EditPriceView: View {
    let item: JourneyItem

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.dismiss) private var dismiss

    @State private var amount: String
    @State private var currency: String
    @State private var paidOn: Date
    @State private var miles: String
    /// A listed programme's name, or empty.
    @State private var programme: String
    /// The person chose "Other programme"; its name, if they gave one, is `otherProgramme`.
    @State private var isOtherProgramme: Bool
    @State private var otherProgramme: String
    @State private var isSaving = false
    @State private var errorMessage: String?

    /// Filled here rather than in `onAppear`, which runs after the first frame — long
    /// enough for the date picker to show today and then visibly correct itself.
    init(item: JourneyItem) {
        self.item = item
        let payment = item.payment

        if let minor = payment?.amountMinor, let code = payment?.currency {
            _amount = State(initialValue: "\(Money.major(minor, code))")
            _currency = State(initialValue: code)
        } else {
            _amount = State(initialValue: "")
            _currency = State(initialValue: "TRY")
        }

        let stored = payment?.paidOn.flatMap { Fmt.day(fromISO: $0) }
        // Never a future day: a ticket for next month was paid for already, and a date
        // that has not happened has no rate to price it with.
        _paidOn = State(initialValue: stored ?? min(item.start, .now))

        _miles = State(initialValue: payment?.miles.map { "\($0)" } ?? "")

        // A saved name that is in the list selects it; anything else was typed under Other.
        let saved = payment?.milesProgram ?? ""
        let listed = LoyaltyProgram.named(saved)
        _programme = State(initialValue: listed?.name ?? "")
        _isOtherProgramme = State(initialValue: listed == nil && !saved.isEmpty)
        _otherProgramme = State(initialValue: listed == nil ? saved : "")
    }

    /// Nine digits is more miles than any redemption has ever cost; a tenth is a slip.
    private static let maxMilesDigits = 9

    private var programmeLabel: String {
        if isOtherProgramme { return "Other" }
        return programme.isEmpty ? "Choose" : programme
    }

    /// The count field says what it counts: "Avios" for British Airways, "MR points" for Amex.
    private var milesPlaceholder: String {
        guard let unit = LoyaltyProgram.named(programme)?.unit else { return "Miles or points" }
        return unit.prefix(1).uppercased() + unit.dropFirst()
    }

    private var programmeToSave: String? {
        let name = isOtherProgramme
            ? otherProgramme.trimmingCharacters(in: .whitespacesAndNewlines)
            : programme
        // The server keeps 80 characters; no programme name comes close.
        return name.isEmpty ? nil : String(name.prefix(80))
    }

    private var isStay: Bool { if case .stay = item { true } else { false } }

    private var parsedAmount: Decimal? {
        let cleaned = amount
            .replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: ",", with: ".")
        guard !cleaned.isEmpty else { return nil }
        return Decimal(string: cleaned, locale: Locale(identifier: "en_US_POSIX"))
    }

    private var parsedMiles: Int? {
        let cleaned = miles.filter(\.isNumber)
        return cleaned.isEmpty ? nil : Int(cleaned)
    }

    private var canSave: Bool {
        !isSaving && (parsedAmount != nil || parsedMiles != nil) && !milesTooLarge
    }

    /// Only reachable with a figure saved before the field was limited to nine digits.
    private var milesTooLarge: Bool {
        miles.filter(\.isNumber).count > Self.maxMilesDigits
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Paid in money") {
                    HStack {
                        TextField("Amount", text: $amount)
                            .keyboardType(.decimalPad)
                        Picker("", selection: $currency) {
                            ForEach(currencies, id: \.self) { code in
                                Text(code).tag(code)
                            }
                        }
                        .labelsHidden()
                        .pickerStyle(.menu)
                    }
                    DatePicker(
                        "Paid on", selection: $paidOn,
                        in: ...Date.now,
                        displayedComponents: .date,
                    )
                }

                Section {
                    TextField(milesPlaceholder, text: $miles)
                        .keyboardType(.numberPad)
                        .onChange(of: miles) { _, typed in
                            let digits = String(typed.filter(\.isNumber).prefix(Self.maxMilesDigits))
                            if digits != typed { miles = digits }
                        }

                    NavigationLink {
                        LoyaltyProgramPicker(
                            selection: $programme,
                            isOther: $isOtherProgramme,
                            suggested: LoyaltyProgram.suggested(for: item),
                        )
                    } label: {
                        LabeledContent("Programme") {
                            Text(programmeLabel)
                                .foregroundStyle(
                                    programme.isEmpty && !isOtherProgramme ? Palette.inkTertiary : Palette.ink
                                )
                        }
                    }

                    if isOtherProgramme {
                        TextField("Programme name (optional)", text: $otherProgramme)
                            .textInputAutocapitalization(.words)
                            .autocorrectionDisabled()
                    }
                } header: {
                    Text("Paid in miles or points")
                } footer: {
                    if milesTooLarge {
                        Text("That's more than any programme holds. Check the number.")
                            .foregroundStyle(Palette.alert)
                    }
                }

                Section {
                    Text("The date is when you paid, not when you travel. We keep the exchange rate from that day, so the amount still means something years from now.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                }

                if item.payment != nil {
                    Section {
                        Button("Remove the price", role: .destructive) { clear() }
                            .disabled(isSaving)
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(Type.callout)
                            .foregroundStyle(Palette.alert)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .navigationTitle("What it cost")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if isSaving {
                        ProgressView().controlSize(.small)
                    } else {
                        Button("Save") { save() }
                            .fontWeight(.semibold)
                            .disabled(!canSave)
                    }
                }
            }
        }
        .interactiveDismissDisabled(isSaving)
    }

    /// The few worth offering, with whatever this record already uses first.
    ///
    /// Not every currency the rates cover: a menu of forty is a menu nobody scrolls, and
    /// the short list is the one a traveller reaches for.
    private var currencies: [String] {
        var list = ["TRY", "EUR", "USD", "GBP", "JPY", "CHF", "AED", "SEK"]
        if let existing = item.payment?.currency, !list.contains(existing) {
            list.insert(existing, at: 0)
        }
        return list
    }

    private func save() {
        isSaving = true
        errorMessage = nil
        Task {
            defer { isSaving = false }
            var body = PaymentBody()
            if let value = parsedAmount {
                body.amountMinor = Money.minor(value, currency)
                body.currency = currency
                body.paidOn = Fmt.isoDay(paidOn)
            }
            if let value = parsedMiles, value > 0 {
                body.miles = value
                body.milesProgram = programmeToSave
            }

            do throws(APIError) {
                _ = try await appSession.client.setPayment(
                    recordId: item.id.uuidString, isStay: isStay, body,
                )
                await archive.load(using: appSession, force: true)
                dismiss()
            } catch {
                appSession.handleExpiry(error)
                errorMessage = message(for: error)
            }
        }
    }

    /// A refused price is nearly always something the person can fix, so it must read as
    /// one. "The server gave an answer we did not expect" is what a 422 looked like before
    /// this, which told somebody with a bad date to try the same thing again.
    private func message(for error: APIError) -> String {
        if case .unexpected(let status) = error, status == 422 {
            return "Check the date — it cannot be in the future — and that the amounts are numbers."
        }
        return error.message
    }

    private func clear() {
        isSaving = true
        errorMessage = nil
        Task {
            defer { isSaving = false }
            do throws(APIError) {
                try await appSession.client.clearPayment(
                    recordId: item.id.uuidString, isStay: isStay,
                )
                await archive.load(using: appSession, force: true)
                dismiss()
            } catch {
                appSession.handleExpiry(error)
                errorMessage = error.message
            }
        }
    }

}
