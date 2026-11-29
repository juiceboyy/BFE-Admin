import { accessToken } from './auth.js';
import { fetchWithRetry } from '../utils/network.js';

let _sheetMetaCache = null; // Array<{ title, sheetId, rowCount, columnCount }> | null

export function clearSheetMetaCache() {
    _sheetMetaCache = null;
}

/**
 * Converteert een 1-based kolomnummer naar een Google Sheets kolomletter (1 -> A, 26 -> Z, 27 -> AA).
 * @param {number} colIndex
 * @returns {string}
 */
export function columnIndexToLetter(colIndex) {
    let n = Math.max(1, Math.floor(Number(colIndex) || 1));
    let letters = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        letters = String.fromCharCode(65 + rem) + letters;
        n = Math.floor((n - 1) / 26);
    }
    return letters;
}

/**
 * Laadt (en cachet) de tabblad-metadata inclusief sheetId en gridProperties (rowCount, columnCount).
 */
export async function loadSpreadsheetMeta(spreadsheetId, forceRefresh = false) {
    if (!accessToken) return [];
    if (_sheetMetaCache && !forceRefresh) return _sheetMetaCache;

    const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title,gridProperties)`;
    const res = await fetchWithRetry(url, {
        headers: { 'Authorization': `Bearer ${accessToken}` }
    });

    if (res.status === 401) throw new Error('TOKEN_EXPIRED');
    if (!res.ok) {
        console.warn('Kon spreadsheet metadata niet inladen voor sheet matching:', res.status);
        return _sheetMetaCache || [];
    }

    const data = await res.json();
    _sheetMetaCache = (data.sheets || [])
        .filter(s => s?.properties?.title)
        .map(s => ({
            title: s.properties.title,
            sheetId: s.properties.sheetId,
            rowCount: s.properties.gridProperties?.rowCount ?? 0,
            columnCount: s.properties.gridProperties?.columnCount ?? 0
        }));

    return _sheetMetaCache;
}

/**
 * Zoekt de sheet-metadata op basis van exacte of soft-match (bijv. "August Verkoop" -> "Aug Verkoop").
 */
export function matchSheetMeta(sheetList, sheetName) {
    if (!sheetName || !Array.isArray(sheetList) || sheetList.length === 0) return null;

    const targetLower = sheetName.toLowerCase();
    const exact = sheetList.find(s => s.title.toLowerCase() === targetLower);
    if (exact) return exact;

    const parts = sheetName.trim().split(/\s+/);
    if (parts.length >= 2) {
        const monthPart = parts[0].toLowerCase().slice(0, 3);
        const typePart = parts[parts.length - 1].toLowerCase();
        const soft = sheetList.find(s => {
            const tLower = s.title.toLowerCase();
            return tLower.startsWith(monthPart) && tLower.includes(typePart);
        });
        if (soft) return soft;
    }

    return null;
}

export async function getSheetMeta(spreadsheetId, sheetName, forceRefresh = false) {
    try {
        const list = await loadSpreadsheetMeta(spreadsheetId, forceRefresh);
        return matchSheetMeta(list, sheetName);
    } catch (e) {
        if (e.message === 'TOKEN_EXPIRED') throw e;
        console.warn('Kon sheet metadata niet ophalen:', e);
        return null;
    }
}

/**
 * Breidt het aantal rijen en/of kolommen van het tabblad automatisch uit via appendDimension
 * wanneer de doelrij of het aantal kolommen buiten de huidige grid-limieten valt.
 */
export async function ensureSheetGridCapacity(spreadsheetId, sheetName, requiredRows, requiredCols, forceRefresh = false) {
    const meta = await getSheetMeta(spreadsheetId, sheetName, forceRefresh);
    if (!meta || meta.sheetId === undefined) return null;

    const requests = [];
    if (requiredRows > meta.rowCount) {
        requests.push({
            appendDimension: {
                sheetId: meta.sheetId,
                dimension: 'ROWS',
                length: requiredRows - meta.rowCount
            }
        });
    }
    if (requiredCols > meta.columnCount) {
        requests.push({
            appendDimension: {
                sheetId: meta.sheetId,
                dimension: 'COLUMNS',
                length: requiredCols - meta.columnCount
            }
        });
    }

    if (requests.length === 0) return meta;

    const res = await fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ requests })
    });

    if (res.status === 401) throw new Error('TOKEN_EXPIRED');
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(`Fout bij uitbreiden van Sheet-grid: ${err?.error?.message || res.status}`);
    }

    meta.rowCount = Math.max(meta.rowCount, requiredRows);
    meta.columnCount = Math.max(meta.columnCount, requiredCols);
    return meta;
}

/**
 * Werkt SUM/SUBTOTAL-formules in de verschoven Totalen-rij bij zodat de nieuw ingevoegde rij wordt meegenomen.
 */
async function extendTotalenRowFormulas(spreadsheetId, sheetName, totalenRow, prevLastDataRow, newLastDataRow, columnCount) {
    if (prevLastDataRow < 2) return;

    const endCol = columnIndexToLetter(Math.max(1, columnCount || 26));
    const formulaRes = await fetchWithRetry(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${sheetName}'!A${totalenRow}:${endCol}${totalenRow}?valueRenderOption=FORMULA`,
        { headers: { 'Authorization': `Bearer ${accessToken}` } }
    );

    if (formulaRes.status === 401) throw new Error('TOKEN_EXPIRED');
    if (!formulaRes.ok) return;

    const formulaJson = await formulaRes.json();
    const rowFormulas = formulaJson.values?.[0];
    if (!Array.isArray(rowFormulas) || rowFormulas.length === 0) return;

    const rangeEndRe = new RegExp(`(:\\$?[A-Z]+\\$?)${prevLastDataRow}(?!\\d)`, 'g');
    const updates = [];

    rowFormulas.forEach((cell, idx) => {
        if (typeof cell === 'string' && cell.startsWith('=')) {
            const updated = cell.replace(rangeEndRe, `$1${newLastDataRow}`);
            if (updated !== cell) {
                const colLetter = columnIndexToLetter(idx + 1);
                updates.push({
                    range: `'${sheetName}'!${colLetter}${totalenRow}`,
                    values: [[updated]]
                });
            }
        }
    });

    if (updates.length === 0) return;

    const batchRes = await fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            valueInputOption: 'USER_ENTERED',
            data: updates
        })
    });

    if (batchRes.status === 401) throw new Error('TOKEN_EXPIRED');
}

/**
 * Voegt een nieuwe lege rij in direct boven de Totalen-rij zodat Totalen en formules behouden blijven
 * en het tabblad automatisch meegroeit zonder buiten de grid-limieten te lopen.
 * @returns {Promise<boolean>} true als de rij succesvol is ingevoegd
 */
export async function insertRowAboveTotalen(spreadsheetId, sheetName, totalenRow) {
    const meta = await getSheetMeta(spreadsheetId, sheetName);
    if (!meta || meta.sheetId === undefined) return false;

    const res = await fetchWithRetry(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            requests: [{
                insertDimension: {
                    range: {
                        sheetId: meta.sheetId,
                        dimension: 'ROWS',
                        startIndex: totalenRow - 1,
                        endIndex: totalenRow
                    },
                    inheritFromBefore: totalenRow > 2
                }
            }]
        })
    });

    if (res.status === 401) throw new Error('TOKEN_EXPIRED');
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(`Fout bij invoegen rij boven Totalen: ${err?.error?.message || res.status}`);
    }

    meta.rowCount += 1;

    try {
        await extendTotalenRowFormulas(
            spreadsheetId,
            sheetName,
            totalenRow + 1,
            totalenRow - 1,
            totalenRow,
            meta.columnCount
        );
    } catch (e) {
        if (e.message === 'TOKEN_EXPIRED') throw e;
        console.warn('Kon Totalen-formules niet automatisch bijwerken:', e);
    }

    return true;
}
