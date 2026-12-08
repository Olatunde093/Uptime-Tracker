const fs = require("fs");
const path = require("path");

const sleep = milliseconds =>
  new Promise(resolve => {
    setTimeout(resolve, milliseconds);
  });

function findNewestOtpFile(
  folder,
  loginStartedAt
) {
  if (!fs.existsSync(folder)) {
    return null;
  }

  const loginTime =
    new Date(loginStartedAt).getTime();

  /*
    Allow 60 seconds for small clock differences
    between Outlook, Power Automate, OneDrive,
    and the monitoring computer.
  */

  const oldestAcceptedTime =
    loginTime - 60000;

  const files = fs
    .readdirSync(folder)
    .filter(fileName =>
      /^otp-.*\.(json|txt)$/i.test(fileName)
    )
    .map(fileName => {
      const fullPath = path.join(
        folder,
        fileName
      );

      try {
        const stats =
          fs.statSync(fullPath);

        return {
          fileName,
          fullPath,
          modifiedAt: stats.mtimeMs,
          size: stats.size,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .filter(file =>
      file.modifiedAt >=
        oldestAcceptedTime &&
      file.size > 0
    )
    .sort(
      (first, second) =>
        second.modifiedAt -
        first.modifiedAt
    );

  return files[0] || null;
}

function extractOtpFromFile(
  otpFile,
  digits = 6
) {
  const content = fs
    .readFileSync(
      otpFile,
      "utf8"
    )
    .trim();

  if (!content) {
    throw new Error(
      "MFA_EMAIL_FILE_EMPTY"
    );
  }

  /*
    Preferred format: the entire file contains
    only the six-digit OTP.
  */

  const exactOtpPattern =
    new RegExp(
      `^[0-9]{${digits}}$`
    );

  if (
    exactOtpPattern.test(content)
  ) {
    return content;
  }

  /*
    Also support valid JSON in case the Power
    Automate Flow is upgraded later.
  */

  if (
    content.startsWith("{")
  ) {
    const data =
      JSON.parse(content);

    const directOtp =
      String(data.otp || "")
        .trim()
        .replace(/\s+/g, "");

    if (
      exactOtpPattern.test(
        directOtp
      )
    ) {
      return directOtp;
    }

    const body =
      String(data.body || "");

    const matches =
      body.match(
        new RegExp(
          `\\b[0-9]{${digits}}\\b`,
          "g"
        )
      ) || [];

    const uniqueMatches = [
      ...new Set(matches),
    ];

    if (
      uniqueMatches.length === 1
    ) {
      return uniqueMatches[0];
    }

    if (
      uniqueMatches.length > 1
    ) {
      throw new Error(
        "MFA_EMAIL_AMBIGUOUS_CODE"
      );
    }
  }

  /*
    Final fallback for text containing one
    identifiable six-digit number.
  */

  const matches =
    content.match(
      new RegExp(
        `\\b[0-9]{${digits}}\\b`,
        "g"
      )
    ) || [];

  const uniqueMatches = [
    ...new Set(matches),
  ];

  if (
    uniqueMatches.length === 1
  ) {
    return uniqueMatches[0];
  }

  if (
    uniqueMatches.length > 1
  ) {
    throw new Error(
      "MFA_EMAIL_AMBIGUOUS_CODE"
    );
  }

  throw new Error(
    "MFA_EMAIL_CODE_NOT_FOUND"
  );
}

async function deleteOtpFile(
  otpFile
) {
  const shouldDelete =
    String(
      process.env
        .DELETE_CONSUMED_OTP_FILE ??
        "true"
    ).toLowerCase() === "true";

  if (!shouldDelete) {
    console.log(
      `OTP file retained for debugging: ${otpFile}`
    );

    return;
  }

  for (
    let attempt = 1;
    attempt <= 5;
    attempt += 1
  ) {
    try {
      if (
        fs.existsSync(otpFile)
      ) {
        fs.unlinkSync(otpFile);
      }

      return;
    } catch (error) {
      if (
        error.code !== "EBUSY" &&
        error.code !== "EPERM"
      ) {
        throw error;
      }

      await sleep(1000);
    }
  }

  throw new Error(
    "MFA_EMAIL_FILE_DELETE_FAILED"
  );
}

async function waitForEmailOtp({
  rule,
  loginStartedAt,
}) {
  const enabled =
    String(
      process.env.EMAIL_OTP_ENABLED
    ).toLowerCase() === "true";

  if (!enabled) {
    throw new Error(
      "EMAIL_OTP_NOT_ENABLED"
    );
  }

  const root =
    process.env.OTP_FILE_ROOT;

  if (!root) {
    throw new Error(
      "OTP_FILE_ROOT_NOT_CONFIGURED"
    );
  }

  if (
    !rule ||
    !rule.folderName
  ) {
    throw new Error(
      "OTP_FOLDER_NOT_CONFIGURED"
    );
  }

  const otpFolder = path.join(
    root,
    rule.folderName
  );

  const timeout = Number(
    process.env
      .EMAIL_OTP_TIMEOUT_MS ||
      180000
  );

  const pollingInterval = Number(
    process.env
      .EMAIL_OTP_POLL_INTERVAL_MS ||
      3000
  );

  const digits = Number(
    rule.otpDigits || 6
  );

  const deadline =
    Date.now() + timeout;

  console.log(
    `Waiting for email OTP in: ${otpFolder}`
  );

  while (
    Date.now() < deadline
  ) {
    const file =
      findNewestOtpFile(
        otpFolder,
        loginStartedAt
      );

    if (!file) {
      await sleep(
        pollingInterval
      );

      continue;
    }

    try {
      const otp =
        extractOtpFromFile(
          file.fullPath,
          digits
        );

      if (
        !new RegExp(
          `^[0-9]{${digits}}$`
        ).test(otp)
      ) {
        throw new Error(
          "MFA_EMAIL_INVALID_CODE"
        );
      }

      console.log(
        `Valid ${digits}-digit OTP found for ${rule.folderName}.`
      );

      /*
        Never print the OTP itself.
      */

      await deleteOtpFile(
        file.fullPath
      );

      return otp;
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        error.code === "EBUSY" ||
        error.code === "EPERM" ||
        error.code === "ENOENT"
      ) {
        await sleep(
          pollingInterval
        );

        continue;
      }

      throw error;
    }
  }

  throw new Error(
    `MFA_EMAIL_TIMEOUT:${rule.folderName}`
  );
}

module.exports = {
  waitForEmailOtp,
};