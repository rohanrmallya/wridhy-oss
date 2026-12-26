import { PDFParse } from 'pdf-parse'
import {
  throwIfPasswordError,
  type BankParser,
  type ParsedTransaction,
  type ParseOptions,
} from '../base.parser.js'
import { createParserLogger } from '../logger.js'

const log = createParserLogger('hdfc_credit_pdf')

/**
 * HDFC Bank Credit Card Statement Parser (PDF)
 *
 * Supports HDFC credit card PDF statements (including password-protected PDFs
 * when `options.password` is provided).
 *
 * Expected table columns:
 *   DATE & TIME | TRANSACTION DESCRIPTION | [Reward/Bonvoy Points] | AMOUNT | [PI]
 *
 * Notes:
 * - HDFC PDFs encode the ₹ symbol as `C` in extracted text (e.g. `C 429.00` or `+ C 2.00`).
 * - Credits are indicated by `+` before the currency/amount or `Cr`/`CR` after the amount.
 * - A trailing `l` (or bullet) from the Purchase Indicator (PI) column may appear at line end.
 */
export const hdfcCreditPdfParser: BankParser = {
  bankId: 'hdfc_credit_pdf',
  displayName: 'HDFC Bank Credit Card (PDF)',

  async parse(buffer: ArrayBuffer, options?: ParseOptions): Promise<ParsedTransaction[]> {
    log.debug(`Starting parse on buffer of size ${buffer.byteLength} bytes`)

    // Quick magic-bytes check so non-PDF buffers (e.g. XLSX/CSV) fail fast without invoking pdf-parse
    const header = new TextDecoder('ascii').decode(new Uint8Array(buffer.slice(0, 5)))
    if (!header.startsWith('%PDF-')) {
      log.debug('Buffer does not start with %PDF- magic header; skipping PDF parser')
      return []
    }

    try {
      const parser = new PDFParse({
        data: new Uint8Array(buffer),
        ...(options?.password ? { password: options.password } : {}),
      })
      const result = await parser.getText()
      const lines = result.text.split(/\r?\n/)
      log.debug(`Extracted PDF text length: ${result.text.length} chars, total lines: ${lines.length}`)

      const transactions: ParsedTransaction[] = []
      let inTransactionSection = false

      interface PendingTxn {
        dateStr: string
        timeStr?: string | undefined
        parts: string[]
      }
      let pending: PendingTxn | null = null

      // Matches "03/05/2026| 20:42 <rest>" or "03/05/2026 <rest>"
      const txnStartRegex = /^(\d{2}\/\d{2}\/\d{4})(?:\s*\|\s*(\d{2}:\d{2}(?::\d{2})?))?\s+(.*)$/

      const flushPending = () => {
        if (!pending) return
        const txn = parsePendingTransaction(pending.dateStr, pending.timeStr, pending.parts)
        if (txn) {
          transactions.push(txn)
        } else {
          log.debug(
            `Skipped unparseable transaction block: ${pending.dateStr} ${pending.parts.join(' ')}`
          )
        }
        pending = null
      }

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue

        // Detect start of transaction table on any page
        if (/^DATE\s*&\s*TIME\s+TRANSACTION\s+DESCRIPTION/i.test(line)) {
          flushPending()
          inTransactionSection = true
          continue
        }

        if (!inTransactionSection) continue

        // Detect end of transaction table on the current page
        if (
          /^Page\s+\d+\s+of\s+\d+$/i.test(line) ||
          /^--\s*\d+\s+of\s+\d+\s*--$/i.test(line) ||
          /Points Summary$/i.test(line) ||
          /^Reward Points Summary/i.test(line) ||
          /^Rewards Program/i.test(line) ||
          /^GST Summary/i.test(line) ||
          /^Account Summary/i.test(line) ||
          /^Important Information$/i.test(line) ||
          /^Useful Links$/i.test(line) ||
          /^STATEMENT SUMMARY$/i.test(line) ||
          /^International Transactions$/i.test(line)
        ) {
          flushPending()
          inTransactionSection = false
          continue
        }

        // Check if this line starts a new transaction
        const startMatch = line.match(txnStartRegex)
        if (startMatch) {
          flushPending()
          pending = {
            dateStr: startMatch[1]!,
            timeStr: startMatch[2],
            parts: startMatch[3] ? [startMatch[3].trim()] : [],
          }
          continue
        }

        // Continuation line for a wrapped transaction description
        if (pending) {
          pending.parts.push(line)
        }
      }

      flushPending()

      log.debug(`Finished parsing HDFC credit card PDF: extracted ${transactions.length} transactions`)
      return transactions
    } catch (err: unknown) {
      throwIfPasswordError(err)
      log.error('Exception during HDFC credit card PDF parsing:', err)
      return []
    }
  },
}

/**
 * Parse a buffered transaction block into a ParsedTransaction.
 *
 * Examples:
 * - Debit:  "WWW SWIGGY COMGURGAON C 2.00 l"
 * - Credit: "WWW SWIGGY COMGURGAON + C 2.00 l"
 * - With Cr suffix: "NEFT PAYMENT 5,000.00 Cr"
 */
function parsePendingTransaction(
  dateStr: string,
  timeStr: string | undefined,
  parts: string[]
): ParsedTransaction | null {
  const joined = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (!joined) return null

  const [day, month, year] = dateStr.split('/').map(Number)
  let hours = 0
  let minutes = 0
  let seconds = 0
  if (timeStr) {
    const timeParts = timeStr.split(':').map(Number)
    hours = timeParts[0] || 0
    minutes = timeParts[1] || 0
    seconds = timeParts[2] || 0
  }

  const date = new Date(year!, month! - 1, day!, hours, minutes, seconds)
  if (isNaN(date.getTime())) return null

  // Match: <description> [+ ] (C|₹|Rs.)? <amount> [Cr] [PI indicator]
  const match = joined.match(
    /^(.*?)\s*(?:(\+)\s*)?(?:(?:C|₹|Rs\.?)\s*)?([\d,]+\.\d{2})(?:\s+(CR))?(?:\s+[l•●■])?$/i
  )
  if (!match) return null

  const description = match[1]!.trim()
  const isCredit = Boolean(match[2]) || match[4]?.toUpperCase() === 'CR'
  const amount = parseFloat(match[3]!.replace(/,/g, ''))

  if (!description || isNaN(amount) || amount === 0) return null

  const refMatch = description.match(/\(Ref#\s*([^\)]+)\)/i)
  const referenceNo = refMatch ? refMatch[1]!.trim() : undefined

  return {
    date,
    description,
    amount: Math.abs(amount),
    type: isCredit ? 'credit' : 'debit',
    ...(referenceNo ? { referenceNo } : {}),
  }
}
