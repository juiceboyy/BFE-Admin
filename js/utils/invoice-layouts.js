import { 
    renderLesgevenSection, 
    renderRentSection, 
    renderManualSection,
    renderOfferteSection,
    formatDutchBedrag,
    formatDutchTarief
} from './invoice-sections.js';

export { formatDutchBedrag, formatDutchTarief };

export const AMARE_DECLARATION_TEXT = 'De artiest of het gezelschap heeft ervoor gekozen om géén gebruik te maken van de artiestenregeling, dus om géén loonheffingen te laten afdragen en niet verzekerd te zijn voor de werknemersverzekeringen. Door deze keuze mag de opdrachtgever de gage voor het optreden bruto (als uitkoopsom) uitbetalen.';

/**
 * Checks whether the recipient is Amare based on client info fields.
 * @param {Object} clientInfo 
 * @returns {boolean}
 */
export function isAmareInvoice(clientInfo) {
    if (!clientInfo) return false;
    const name = String(clientInfo.name || '');
    const attention = String(clientInfo.attention || '');
    const address = String(clientInfo.address || '');
    const city = String(clientInfo.city || '');
    return /amare/i.test(name) || /amare/i.test(attention) || /amare/i.test(address) || /amare/i.test(city);
}

/**
 * Builds A4 DOM representation of the invoice.
 */
export function buildInvoiceDOM(config) {
    const {
        type, // 'lesgeven', 'rent', or 'manual'
        factuurNummer,
        invoiceDate,
        clientInfo, // { name, attention, address, city }
        items, // for lesgeven: { week, datum, lokatie, activiteit, instrument, uren, tarief }; for rent: { desc, amount }; for manual: { desc, amount, btwRate }
        totals // for lesgeven: { subtotal, travelDays, travelDistance, travelRate, travelAmount, total }; for rent: { subtotal, btwAmount, total }; for manual: { subtotal, btwBreakdown, total }
    } = config;
    const isPaid = Boolean(config.isPaid) && type !== 'offerte';

    const el = document.createElement('div');
    el.dataset.pdfPart = 'page';
    el.dataset.docType = type;
    el.style.width = '794px';
    el.style.minHeight = '1122px';
    el.style.boxSizing = 'border-box';
    el.style.padding = '20mm';
    el.style.backgroundColor = 'white';
    el.style.color = 'black';
    el.style.fontFamily = "'Inter', 'Helvetica Neue', Arial, sans-serif";
    el.style.fontSize = '13px';
    el.style.lineHeight = '1.45';

    const months = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
    const dObj = new Date(invoiceDate);
    const day = dObj.getDate();
    const monthName = months[dObj.getMonth()];
    const yearSuffix = String(dObj.getFullYear()).slice(-2);
    const dateFormatted = `Zoetermeer, ${day} ${monthName} '${yearSuffix}`;

    // Recipient Address
    let recipientHTML = `
        <strong data-pdf-part="recipient-name" style="font-size: 14px; color: #000;">${clientInfo.name}</strong><br>
    `;
    if (clientInfo.attention) recipientHTML += `${clientInfo.attention}<br>`;
    recipientHTML += `${clientInfo.address}<br>${clientInfo.city}`;

    // Section Content
    let itemsHTML = '';
    let totalsHTML = '';
    let notesHTML = '';
    let signatureHTML = '';

    if (type === 'lesgeven') {
        ({ itemsHTML, totalsHTML } = renderLesgevenSection(items, totals));
    } else if (type === 'rent') {
        ({ itemsHTML, totalsHTML } = renderRentSection(items, totals));
    } else if (type === 'manual') {
        ({ itemsHTML, totalsHTML } = renderManualSection(items, totals, { isPaid }));
    } else if (type === 'offerte') {
        ({ itemsHTML, totalsHTML, notesHTML, signatureHTML } = renderOfferteSection(items, totals, config.meta || {}));
    }

    const hasAmareDeclaration = config.isAmare ||
        config.includeArtistDeclaration ||
        (config.optOutClause !== undefined ? config.optOutClause : isAmareInvoice(clientInfo));

    const artistDeclarationHTML = (hasAmareDeclaration && type !== 'offerte') ? `
        <!-- Artist Declaration (Amare) -->
        <div data-pdf-part="amare" style="margin-top: 25px; margin-bottom: 25px; padding: 10px 14px; border: 1px solid #d1d5db; background-color: #f9fafb; border-radius: 4px; font-size: 11.5px; line-height: 1.5; color: #1f2937;">
            <p style="margin: 0; font-style: italic;">
                ${AMARE_DECLARATION_TEXT}
            </p>
        </div>
    ` : '';

    const footerMarginTop = hasAmareDeclaration ? '25px' : '45px';
    const recipientLabel = type === 'offerte' ? 'Offerte voor:' : 'Factuur voor:';
    const headerMarginBottom = type === 'offerte' ? '35px' : '50px';
    const addressMarginBottom = type === 'offerte' ? '30px' : '40px';
    const summaryMarginY = type === 'offerte' ? '20px' : '25px';

    let titleBlockHTML = '';
    let footerHTML = '';

    if (type === 'offerte') {
        const meta = config.meta || {};
        const validityDays = meta.validityDays || 30;
        const cleanOfferteNummer = String(factuurNummer || '').replace(/^BFE\d+OF\s*/i, '').trim();
        titleBlockHTML = `
            <div data-pdf-part="title" style="margin-bottom: 30px; text-align: center; border-top: 1px solid #000; border-bottom: 1px solid #000; padding: 12px 0;">
                <h2 data-pdf-part="title-heading" style="font-size: 20px; font-weight: bold; margin: 0; letter-spacing: 0.5px;">Offerte ${cleanOfferteNummer}</h2>
            </div>
        `;

        footerHTML = `
            <div data-pdf-part="footer" style="margin-top: 20px; font-size: 11.5px; line-height: 1.45; border-top: 1px solid #eee; padding-top: 10px;">
                <p style="margin: 0; color: #555;">
                    Deze offerte is ${validityDays} dagen geldig na dagtekening. Na schriftelijk akkoord of ondertekening geldt de offerte als opdrachtbevestiging.
                </p>
            </div>
        `;
    } else {
        titleBlockHTML = isPaid ? `
            <div data-pdf-part="title" style="margin-bottom: 45px; text-align: center; border-top: 1px solid #000; border-bottom: 1px solid #000; padding: 12px 0;">
                <h2 data-pdf-part="title-heading" style="font-size: 20px; font-weight: bold; margin: 0; letter-spacing: 0.5px;">Factuur ${factuurNummer}</h2>
                <table data-pdf-part="paid-status" style="margin: 10px auto 0 auto; border-collapse: collapse;">
                    <tr>
                        <td data-pdf-part="paid-status-cell" style="padding: 7px 20px; border: 1px solid #047857; background-color: #ecfdf5; text-align: center; color: #065f46; line-height: 1.4;">
                            <span data-pdf-part="paid-status-title" style="font-size: 13px; font-weight: bold; color: #065f46;">VOLDAAN - REEDS BETAALD</span><br>
                            <span data-pdf-part="paid-status-sub" style="font-size: 11px; font-weight: normal; color: #065f46;">U hoeft dit bedrag niet meer over te maken</span>
                        </td>
                    </tr>
                </table>
            </div>
        ` : `
            <div data-pdf-part="title" style="margin-bottom: 45px; text-align: center; border-top: 1px solid #000; border-bottom: 1px solid #000; padding: 12px 0;">
                <h2 data-pdf-part="title-heading" style="font-size: 20px; font-weight: bold; margin: 0; letter-spacing: 0.5px;">Factuur ${factuurNummer}</h2>
                <p data-pdf-part="title-sub" style="margin: 4px 0 0 0; font-size: 12px; color: #333;">Gelieve bij betaling dit nummer te vermelden</p>
            </div>
        `;

        footerHTML = isPaid ? `
            <div data-pdf-part="footer" style="margin-top: ${footerMarginTop}; font-size: 12.5px; line-height: 1.5; border-left: 3px solid #047857; background-color: #ecfdf5; padding: 11px 14px; border-radius: 4px; color: #065f46;">
                <p style="margin: 0; font-weight: 700; color: #065f46;">
                    Deze factuur is reeds betaald.
                </p>
                <p style="margin: 3px 0 0 0; color: #065f46;">
                    U hoeft dit bedrag niet meer over te maken. Deze factuur dient uitsluitend voor uw administratie.
                </p>
            </div>
        ` : `
            <div data-pdf-part="footer" style="margin-top: ${footerMarginTop}; font-size: 12.5px; line-height: 1.5; border-top: 1px solid #eee; padding-top: 15px;">
                <p style="margin: 0; color: #111;">
                    Betalingswijze: per bank IBAN <strong>NL47INGB0005023386</strong> tnv <strong>Ronald van Holst te Zoetermeer</strong>, ovv factuurnummer.
                </p>
                <p style="margin: 4px 0 0 0; font-weight: bold; color: #000;">
                    Te betalen binnen 15 dagen na ontvangst factuur.
                </p>
            </div>
        `;
    }

    el.innerHTML = `
        <div data-pdf-part="content-root">
            <!-- Header -->
            <div data-pdf-part="header" style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: ${headerMarginBottom};">
                <div>
                    <h1 data-pdf-part="brand-title" style="font-size: 28px; font-weight: bold; margin: 0 0 10px 0; color: #000; letter-spacing: -0.5px;">Big Fish Entertainment</h1>
                    <p data-pdf-part="brand-name" style="margin: 0; font-weight: 500; font-size: 14px;">Ronald van Holst</p>
                    <p data-pdf-part="brand-line" style="margin: 2px 0 0 0; font-size: 13px; color: #333;">Kortlandpad 62</p>
                    <p data-pdf-part="brand-gap" style="margin: 2px 0 15px 0; font-size: 13px; color: #333;">2729DN Zoetermeer</p>
                    <p data-pdf-part="brand-meta" style="margin: 0; font-size: 12px; color: #555;">tel.: 06 2888 4143</p>
                    <p data-pdf-part="brand-meta" style="margin: 2px 0 0 0; font-size: 12px; color: #555;">BTW-id: NL001638587B88</p>
                    <p data-pdf-part="brand-meta" style="margin: 2px 0 0 0; font-size: 12px; color: #555;">KvK nr: 34393338</p>
                </div>
                
                <div data-pdf-part="logo-wrap" style="margin-top: 5px;">
                    <img data-pdf-part="logo" src="images/logo.png" alt="Logo" style="width: 140px; height: auto; display: block;" />
                </div>
            </div>

            <!-- Address details -->
            <div data-pdf-part="address" style="margin-bottom: ${addressMarginBottom}; font-size: 13px;">
                <table style="width: 100%; border-collapse: collapse;">
                    <tr>
                        <td style="width: 18%; vertical-align: top; font-weight: bold; color: #333;">${recipientLabel}</td>
                        <td style="width: 47%; vertical-align: top; line-height: 1.45;">
                            ${recipientHTML}
                        </td>
                        <td data-pdf-part="invoice-date" style="width: 35%; vertical-align: bottom; text-align: right; font-weight: 500; font-size: 13px;">
                            ${dateFormatted}
                        </td>
                    </tr>
                </table>
            </div>

            <!-- Title Block -->
            ${titleBlockHTML}

            <!-- Items list/table -->
            ${itemsHTML}

            <!-- Summary & Totals -->
            <div data-pdf-part="summary-wrap" style="margin-top: ${summaryMarginY}; margin-bottom: ${summaryMarginY}; font-size: 13px; line-height: 1.6;">
                ${totalsHTML}
            </div>

            ${notesHTML}
            ${signatureHTML}
            ${artistDeclarationHTML}

            <!-- Payment Terms Footer -->
            ${footerHTML}
        </div>
    `;

    return el;
}
