/*
|--------------------------------------------------------------------------
| HTML helpers
|--------------------------------------------------------------------------
*/

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatValueAsHtml(value) {
  return escapeHtml(value)
    .replace(/\r?\n/g, "<br>");
}

/*
|--------------------------------------------------------------------------
| Build one formatted email
|--------------------------------------------------------------------------
*/

function buildEmailBody(title, facts, color) {
  const headingColor =
    color === "attention"
      ? "#b91c1c"
      : "#166534";

  const rows = Object.entries(facts)
    .map(([label, value]) => {
      const isResults = label === "Results";

      if (isResults) {
        return `
          <tr>
            <td colspan="2" style="
              padding: 14px;
              border-top: 2px solid #cbd5e1;
              background-color: #f8fafc;
              vertical-align: top;
            ">
              <div style="
                color: #172554;
                font-weight: 700;
                margin-bottom: 10px;
              ">
                ${escapeHtml(label)}
              </div>

              <div style="
                line-height: 1.6;
                white-space: normal;
              ">
                ${formatValueAsHtml(value)}
              </div>
            </td>
          </tr>
        `;
      }

      return `
        <tr>
          <td style="
            width: 260px;
            padding: 10px 12px;
            border-bottom: 1px solid #e5e7eb;
            background-color: #f8fafc;
            color: #172554;
            font-weight: 600;
            vertical-align: top;
          ">
            ${escapeHtml(label)}
          </td>

          <td style="
            padding: 10px 12px;
            border-bottom: 1px solid #e5e7eb;
            vertical-align: top;
          ">
            ${formatValueAsHtml(value)}
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <!DOCTYPE html>
    <html>
      <body style="
        margin: 0;
        padding: 20px;
        background-color: #f1f5f9;
        font-family: 'Segoe UI', Arial, sans-serif;
        color: #1f2937;
      ">
        <div style="
          max-width: 1000px;
          margin: 0 auto;
          background-color: #ffffff;
          border: 1px solid #dbe3ec;
          border-radius: 8px;
          overflow: hidden;
        ">
          <div style="
            padding: 18px 22px;
            background-color: ${headingColor};
            color: #ffffff;
          ">
            <h2 style="
              margin: 0;
              font-size: 22px;
            ">
              ${escapeHtml(title)}
            </h2>
          </div>

          <div style="padding: 18px 22px;">
            <p style="
              margin-top: 0;
              color: #475569;
            ">
              The scheduled eTrade monitoring cycle has completed.
            </p>

            <table role="presentation" style="
              width: 100%;
              border-collapse: collapse;
              border: 1px solid #e5e7eb;
            ">
              ${rows}
            </table>

            <p style="
              margin: 18px 0 0;
              color: #64748b;
              font-size: 12px;
              line-height: 1.5;
            ">
              This is an automated monitoring report.
              “Online, login not tested” confirms that the public
              portal responded, but does not confirm authenticated
              dashboard access.
            </p>
          </div>
        </div>
      </body>
    </html>
  `;
}

/*
|--------------------------------------------------------------------------
| Build Teams card
|--------------------------------------------------------------------------
*/

function buildAdaptiveCard(title, facts, color) {
  const factBlocks = Object.entries(facts).map(
    ([label, value]) => ({
      type: "TextBlock",
      wrap: true,
      spacing: label === "Results"
        ? "Large"
        : "Medium",
      separator: label === "Results",
      text: `**${label}:** ${String(value)}`,
    })
  );

  return {
    $schema:
      "http://adaptivecards.io/schemas/adaptive-card.json",

    type: "AdaptiveCard",
    version: "1.4",

    body: [
      {
        type: "TextBlock",
        size: "Large",
        weight: "Bolder",
        wrap: true,
        text: title,
        color,
      },

      ...factBlocks,
    ],
  };
}

/*
|--------------------------------------------------------------------------
| Send one Workflow request
|--------------------------------------------------------------------------
*/

async function sendTeams(
  title,
  facts,
  color = "attention"
) {
  const webhookUrl =
    process.env.TEAMS_WORKFLOW_URL;

  if (!webhookUrl) {
    console.log(
      "Teams alert skipped: " +
      "TEAMS_WORKFLOW_URL is not configured."
    );

    return false;
  }

  const emailSubject = title;

  const emailBody = buildEmailBody(
    title,
    facts,
    color
  );

  const adaptiveCard = buildAdaptiveCard(
    title,
    facts,
    color
  );

  /*
    One payload and one HTTP request.

    The Workflow can use:
      triggerBody()?['emailSubject']
      triggerBody()?['emailBody']

    The Teams action continues to use attachments.
  */

  const payload = {
    type: "message",

    emailSubject,
    emailBody,

    attachments: [
      {
        contentType:
          "application/vnd.microsoft.card.adaptive",

        contentUrl: null,
        content: adaptiveCard,
      },
    ],
  };

  const response = await fetch(
    webhookUrl,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
      },

      body: JSON.stringify(payload),
    }
  );

  if (!response.ok) {
    const responseText =
      await response.text();

    throw new Error(
      `Teams Workflow returned HTTP ` +
      `${response.status}: ` +
      `${responseText.slice(0, 500)}`
    );
  }

  return true;
}

module.exports = {
  sendTeams,
};