import { accessToken } from './auth.js';
import { fetchWithRetry } from '../utils/network.js';
import {
    clearSheetMetaCache,
    columnIndexToLetter,
    getSheetMeta,
    ensureSheetGridCapacity,
    insertRowAboveTotalen
} from './storage-grid.js';

export * from './storage-drive.js';

export const SPREADSHEET_ID = '119dQIOSLFpKDqWUQUMWTU9miIKP3MOR1VHFB5yzmBrg';

// Per-session caches to stay within the Sheets API 60-reads/min quota.
const _headerCache = new Map(); // sheetName -> string[]
const _rowCache    = new Map(); // sheetName -> { emptyRows: number[], appendRow: number, totalenRow: number|null }

export function clearSheetCaches() {
    _headerCache.clear();
    _rowCache.clear();
    clearSheetMetaCache();
}

export async function resolveRealSheetName(sheetName) {
    if (!sheetName) return sheetName;
    if (!accessToken) return sheetName;
    const meta = await getSheetMeta(SPREADSHEET_ID, sheetName);
    return meta?.title || sheetName;
}

function isTotalenRow(row) {
    return row.slice(0, 5).some(cell => {
        const val = String(cell || '').trim().toLowerCase();
        return val === 'totalen' || val === 'totaal' || /^(?:totaal|totalen)\s*:$/.test(val);
    });
}

function isRowEmptyOrPreallocated(row, headers, datumIdx, descIdx, clientIdx) {
    if (headers.length > 0) {
        const hasDatum = datumIdx !== -1 && row[datumIdx] !== undefined && String(row[datumIdx]).trim() !== '';
        const hasDesc = descIdx !== -1 && row[descIdx] !== undefined && String(row[descIdx]).trim() !== '';
        const hasClient = clientIdx !== -1 && row[clientIdx] !== undefined && String(row[clientIdx]).trim() !== '';

        let hasAmount = false;
        headers.forEach((h, idx) => {
            if (h.includes('totaal') || h.includes('bedrag') || h.includes('omzet') || h.includes('btw') || h.includes('excl') || h.includes('vergoeding') || h.includes('voorbelasting')) {
                const v = String(row[idx] ?? '').trim();
                if (v !== '' && v !== '0' && v !== '0,00') {
                    hasAmount = true;
                }
            }
        });

        return !(hasDatum || hasDesc || hasClient || hasAmount);
    }

    // Fallback check if headers are not available: ignore column index 1 (Factuurnummer)
    for (let colIdx = 0; colIdx < row.length; colIdx++) {
        if (colIdx === 1) continue;
        const val = String(row[colIdx] || '').trim();
        if (val !== '' && val !== '0' && val !== '0,00') {
            return false;
        }
    }
    return true;
}

async function scanSheetRowState(sheetName) {
    const meta = await getSheetMeta(SPREADSHEET_ID, sheetName);
    const readEndCol = meta?.columnCount ? columnIndexToLetter(meta.columnCount) : 'Z';

    const getRes = await fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/'${sheetName}'!A1:${readEndCol}`, {
        headers: { 'Authorization': `Bearer ${accessToken}` }
    });

    if (getRes.status === 401) throw new Error('TOKEN_EXPIRED');
    if (!getRes.ok) {
        const error = await getRes.json();
        throw new Error(`Fout bij ophalen sheet data: ${error.error.message}`);
    }

    const getJson = await getRes.json();
    const rows = getJson.values || [];

    const emptyRows = [];
    let totalenRow = null;
    let appendRow = rows.length + 1;

    if (rows.length > 0) {
        const headerRow = rows[0] || [];
        const headers = headerRow.map(h => String(h || '').toLowerCase().trim());
        const getIdx = (keywords) => headers.findIndex(h => keywords.some(kw => h.includes(kw)));

        const datumIdx = getIdx(['datum', 'date']);
        const descIdx = getIdx(['omschrijving', 'beschrijving']);
        const clientIdx = getIdx(['klant', 'relatie', 'naam', 'debiteur', 'leverancier']);

        for (let i = 1; i < rows.length; i++) {
            const row = rows[i] || [];

            if (isTotalenRow(row)) {
                totalenRow = i + 1;
                appendRow = i + 1;
                break;
            }

            if (isRowEmptyOrPreallocated(row, headers, datumIdx, descIdx, clientIdx)) {
                emptyRows.push(i + 1);
            }
        }
    }

    return { emptyRows, appendRow, totalenRow };
}

async function writeRowValues(sheetName, targetRow, data) {
    const writeEndCol = columnIndexToLetter(Math.max(1, data.length));
    return fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/'${sheetName}'!A${targetRow}:${writeEndCol}${targetRow}?valueInputOption=USER_ENTERED`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ values: [data] })
    });
}

/**
 * Voegt een rij toe aan de Google Sheet op de eerste lege plek.
 * Als de Totalen-rij wordt bereikt, wordt er netjes een nieuwe rij boven Totalen ingevoegd.
 * Als het tabblad vol is, worden extra rijen/kolommen automatisch toegevoegd.
 * @param {string} sheetName - De naam van het tabblad (bijv. 'Jan Inkoop').
 * @param {Array} data - Array met waarden [datum, factuurnummer, omschrijving, leverancier, totaal, btw, excl]
 */
export async function insertRowInSheet(sheetName, data, targetRowOverride = null) {
    if (!accessToken) throw new Error("Niet ingelogd bij Google.");
    sheetName = await resolveRealSheetName(sheetName);

    const requiredCols = Math.max(1, Array.isArray(data) ? data.length : 1);

    try {
        let targetRow;
        let usedEmptyRow = false;
        let state = null;

        if (targetRowOverride !== null) {
            targetRow = targetRowOverride;
            await ensureSheetGridCapacity(SPREADSHEET_ID, sheetName, targetRow, requiredCols);
        } else {
            if (!_rowCache.has(sheetName)) {
                _rowCache.set(sheetName, await scanSheetRowState(sheetName));
            }
            state = _rowCache.get(sheetName);

            if (state.emptyRows.length > 0) {
                targetRow = state.emptyRows[0];
                usedEmptyRow = true;
                await ensureSheetGridCapacity(SPREADSHEET_ID, sheetName, targetRow, requiredCols);
            } else {
                targetRow = state.appendRow;
                if (state.totalenRow !== null && targetRow >= state.totalenRow) {
                    const inserted = await insertRowAboveTotalen(SPREADSHEET_ID, sheetName, state.totalenRow);
                    if (inserted) {
                        state.totalenRow += 1;
                    }
                }
                await ensureSheetGridCapacity(SPREADSHEET_ID, sheetName, targetRow, requiredCols);
            }
        }

        // Write the row using exact column bounds matching data.length
        let response = await writeRowValues(sheetName, targetRow, data);

        if (response.status === 401) throw new Error('TOKEN_EXPIRED');
        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            const msg = error?.error?.message || `HTTP ${response.status}`;

            // Fallback: if cached sheet dimensions were stale (e.g. sheet edited manually), refresh and expand once
            if (response.status === 400 && /exceeds grid limits/i.test(msg)) {
                await ensureSheetGridCapacity(SPREADSHEET_ID, sheetName, targetRow, requiredCols, true);
                response = await writeRowValues(sheetName, targetRow, data);
                if (response.status === 401) throw new Error('TOKEN_EXPIRED');
                if (!response.ok) {
                    const retryErr = await response.json().catch(() => ({}));
                    throw new Error(`Fout bij schrijven naar Sheet: ${retryErr?.error?.message || response.status}`);
                }
            } else {
                throw new Error(`Fout bij schrijven naar Sheet: ${msg}`);
            }
        }

        // Advance cached row state only after write succeeds
        if (targetRowOverride !== null) {
            _rowCache.delete(sheetName);
        } else if (state) {
            if (usedEmptyRow) {
                state.emptyRows.shift();
            } else {
                state.appendRow = targetRow + 1;
            }
        }

        return await response.json();

    } catch (error) {
        console.error('Sheet insert error:', error);
        throw error;
    }
}

export async function getSheetHeaders(sheetName) {
    if (!accessToken) return [];
    sheetName = await resolveRealSheetName(sheetName);
    if (_headerCache.has(sheetName)) return _headerCache.get(sheetName);
    try {
        const meta = await getSheetMeta(SPREADSHEET_ID, sheetName);
        const readEndCol = meta?.columnCount ? columnIndexToLetter(meta.columnCount) : 'Z';
        const res = await fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/'${sheetName}'!A1:${readEndCol}1`, {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        if (res.status === 401) throw new Error('TOKEN_EXPIRED');
        if (!res.ok) return [];

        const json = await res.json();
        if (json.values && json.values[0]) {
            const headers = json.values[0].map(h => String(h || '').toLowerCase());
            _headerCache.set(sheetName, headers);
            return headers;
        }
        return [];
    } catch (e) {
        console.error("Fout bij ophalen headers:", e);
        return [];
    }
}
