require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const OTPAuth = require("otpauth");

const config = require("../config/sites.json");
const db = require("./db");
const { sendTeams } = require("./teams");
const { waitForEmailOtp } = require("./email-otp");

const sleep = milliseconds =>
  new Promise(resolve => {
    setTimeout(resolve, milliseconds);
  });

/*
|--------------------------------------------------------------------------
| General helpers
|--------------------------------------------------------------------------
*/

async function visible(locator, timeout = 1500) {
  try {
    await locator.first().waitFor({
      state: "visible",
      timeout,
    });

    return true;
  } catch {
    return false;
  }
}

function cleanUrl(value) {
  try {
    const url = new URL(value);

    return `${url.origin}${url.pathname}`;
  } catch {
    return "";
  }
}

function cleanErrorMessage(error) {
  return String(error?.message || error || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("Call log:")[0]
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 350);
}

function pageType(value) {
  try {
    const pathname =
      new URL(value).pathname.toLowerCase();

    if (
      pathname.includes("mfa_googleauth") ||
      pathname.includes("googleauth_verify")
    ) {
      return "GOOGLE_MFA";
    }

    if (
      pathname.includes("mfa_email") ||
      pathname.includes("email_verify")
    ) {
      return "EMAIL_MFA";
    }

    if (
      pathname.includes("risksplash") ||
      pathname.includes("/risk")
    ) {
      return "RISK";
    }

    if (pathname.includes("login")) {
      return "LOGIN";
    }

    if (pathname.includes("default.aspx")) {
      return "DASHBOARD";
    }

    return "UNKNOWN";
  } catch {
    return "UNKNOWN";
  }
}

/*
|--------------------------------------------------------------------------
| Lagos date and time
|--------------------------------------------------------------------------
*/

function lagosDate(
  iso = new Date().toISOString()
) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));
}

function lagosTime(
  iso = new Date().toISOString()
) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Lagos",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

function durationText(milliseconds) {
  if (milliseconds < 1000) {
    return `${milliseconds} ms`;
  }

  return `${(milliseconds / 1000).toFixed(1)} seconds`;
}

/*
|--------------------------------------------------------------------------
| Status reporting
|--------------------------------------------------------------------------
*/

function friendlyStatus(result) {
  const labels = {
    UP: "Online, login successful",
    AVAILABLE: "Online, login not tested",
    AVAILABLE_DOWNLOAD:
      "Online, download response received",
    LOGIN_SUCCESS_UNVERIFIED:
      "Login accepted, dashboard not verified",
    MFA_SKIPPED:
      "Online, MFA required but not configured",
    EMAIL_MFA_FAILED:
      "Email OTP could not be completed",
    GOOGLE_MFA_FAILED:
      "Google Authenticator verification failed",
    SECURITY_BLOCKED:
      "Access blocked by local security software",
    DNS_FAILURE:
      "Monitoring computer could not resolve the website",
    CONNECTION_TIMEOUT:
      "Website connection timed out",
    SLOW: "Online but slow",
    DOWN: "Monitoring check failed",
  };

  return labels[result.status] || result.status;
}

function statusSymbol(status) {
  const symbols = {
    UP: "✅",
    AVAILABLE: "✅",
    AVAILABLE_DOWNLOAD: "✅",
    LOGIN_SUCCESS_UNVERIFIED: "⚠️",
    MFA_SKIPPED: "🔐",
    EMAIL_MFA_FAILED: "📧",
    GOOGLE_MFA_FAILED: "🔐",
    SECURITY_BLOCKED: "🛡️",
    DNS_FAILURE: "🌐",
    CONNECTION_TIMEOUT: "⏱️",
    SLOW: "🟠",
    DOWN: "🔴",
  };

  return symbols[status] || "ℹ️";
}

function formatTerminalResult(result) {
  const parts = [
    result.siteName,
    `${statusSymbol(result.status)} ${friendlyStatus(result)}`,
    `${lagosDate(result.completedAt)} at ${lagosTime(
      result.completedAt
    )} WAT`,
    durationText(result.durationMs),
    `Stage: ${result.stage}`,
  ];

  if (result.error) {
    parts.push(`Reason: ${result.error}`);
  }

  return parts.join(" | ");
}

/*
|--------------------------------------------------------------------------
| Availability verification
|--------------------------------------------------------------------------
*/

async function verifyAvailabilityPage(
  page,
  selectors
) {
  const detected =
    pageType(page.url());

  if (
    detected === "RISK" ||
    detected === "LOGIN" ||
    detected === "DASHBOARD"
  ) {
    return detected;
  }

  if (
    await visible(
      page.locator(
        selectors.riskContinue
      ),
      5000
    )
  ) {
    return "RISK";
  }

  if (
    await visible(
      page.locator(
        selectors.username
      ),
      3000
    )
  ) {
    return "LOGIN";
  }

  if (
    await visible(
      page.locator(
        selectors.dashboard
      ),
      3000
    )
  ) {
    return "DASHBOARD";
  }

  const title = await page
    .title()
    .catch(() => "");

  if (title.trim()) {
    return "PUBLIC_PAGE";
  }

  return null;
}

/*
|--------------------------------------------------------------------------
| Dashboard verification
|--------------------------------------------------------------------------
*/

async function waitForDashboard(
  page,
  site,
  selectors
) {
  const selector =
    site.dashboardSelector ||
    selectors.dashboard;

  const timeout = Number(
    site.dashboardWaitMs ||
      process.env.DASHBOARD_WAIT_MS ||
      20000
  );

  const deadline =
    Date.now() + timeout;

  while (Date.now() < deadline) {
    const dashboard =
      page.locator(selector).first();

    if (
      await visible(
        dashboard,
        1500
      )
    ) {
      const box = await dashboard
        .boundingBox()
        .catch(() => null);

      if (
        box &&
        box.width > 0 &&
        box.height > 0
      ) {
        return true;
      }
    }

    await page
      .waitForLoadState(
        "domcontentloaded",
        {
          timeout: 3000,
        }
      )
      .catch(() => {});

    await sleep(1000);
  }

  return false;
}

/*
|--------------------------------------------------------------------------
| Retried navigation
|--------------------------------------------------------------------------
*/

async function createReplacementPage(
  currentPage
) {
  const context =
    currentPage.context();

  const replacementPage =
    await context.newPage();

  await currentPage
    .close()
    .catch(() => {});

  return replacementPage;
}

async function navigateWithRetry(
  page,
  site,
  selectors
) {
  const attempts = Number(
    site.navigationAttempts || 1
  );

  const timeout = Number(
    site.navigationTimeoutMs ||
      process.env.PAGE_LOAD_TIMEOUT_MS ||
      45000
  );

  const retryDelay = Number(
    site.retryDelayMs || 3000
  );

  const waitUntil =
    site.waitUntil ||
    "domcontentloaded";

  let currentPage = page;
  let lastError = null;

  for (
    let attempt = 1;
    attempt <= attempts;
    attempt += 1
  ) {
    try {
      const response =
        await currentPage.goto(
          site.baseUrl,
          {
            waitUntil,
            timeout,
          }
        );

      await sleep(2000);

      const detected =
        pageType(currentPage.url());

      const riskVisible =
        await visible(
          currentPage.locator(
            selectors.riskContinue
          ),
          2500
        );

      const loginVisible =
        await visible(
          currentPage.locator(
            selectors.username
          ),
          2000
        );

      const recognized =
        detected !== "UNKNOWN" ||
        riskVisible ||
        loginVisible;

      /*
        Lighthouse can return an intermediate
        resource on the first request.
      */

      if (
        site.repeatBaseUrl &&
        attempt < attempts &&
        !recognized
      ) {
        await sleep(retryDelay);

        currentPage =
          await createReplacementPage(
            currentPage
          );

        continue;
      }

      return {
        page: currentPage,
        response,
        attempt,
        currentUrl:
          currentPage.url(),
      };
    } catch (error) {
      lastError = error;

      const message =
        cleanErrorMessage(error)
          .toLowerCase();

      if (
        message.includes(
          "download is starting"
        )
      ) {
        if (
          site.repeatBaseUrl &&
          attempt < attempts
        ) {
          await sleep(retryDelay);

          currentPage =
            await createReplacementPage(
              currentPage
            );

          continue;
        }

        return {
          page: currentPage,
          downloadStarted: true,
          attempt,
          currentUrl:
            currentPage.url() ||
            site.baseUrl,
        };
      }

      if (attempt < attempts) {
        await sleep(retryDelay);

        currentPage =
          await createReplacementPage(
            currentPage
          );

        continue;
      }
    }
  }

  throw (
    lastError ||
    new Error(
      "NAVIGATION_FAILED_AFTER_RETRIES"
    )
  );
}

/*
|--------------------------------------------------------------------------
| Failure screenshots
|--------------------------------------------------------------------------
*/

async function captureFailureScreenshot(
  page,
  site
) {
  if (!page) {
    return;
  }

  const directory = path.join(
    __dirname,
    "..",
    "screenshots"
  );

  fs.mkdirSync(directory, {
    recursive: true,
  });

  await page
    .locator(
      'input[type="password"]'
    )
    .fill("")
    .catch(() => {});

  await page
    .locator(
      "#content_txtSecurityCode"
    )
    .fill("")
    .catch(() => {});

  await page
    .screenshot({
      path: path.join(
        directory,
        `${site.id}-${Date.now()}.png`
      ),
      fullPage: true,
    })
    .catch(() => {});
}

/*
|--------------------------------------------------------------------------
| Email MFA
|--------------------------------------------------------------------------
*/

async function completeEmailMfa({
  page,
  site,
  selectors,
  loginStartedAt,
}) {
  if (!site.emailMfa) {
    throw new Error(
      "EMAIL_MFA_SITE_NOT_CONFIGURED"
    );
  }

  console.log(
    `${site.name}: waiting for email OTP`
  );

  const otp =
    await waitForEmailOtp({
      rule: site.emailMfa,
      loginStartedAt,
    });

  const requiredDigits =
    Number(
      site.emailMfa.otpDigits ||
        6
    );

  const otpPattern =
    new RegExp(
      `^[0-9]{${requiredDigits}}$`
    );

  if (
    !otpPattern.test(
      String(otp || "")
    )
  ) {
    throw new Error(
      "EMAIL_MFA_INVALID_OTP_RETURNED"
    );
  }

  console.log(
    `${site.name}: valid email OTP received`
  );

  const otpInput = page
    .locator(
      `${selectors.mfaCode}:visible`
    )
    .first();

  await otpInput.waitFor({
    state: "visible",
    timeout: 20000,
  });

  await otpInput
    .scrollIntoViewIfNeeded();

  await otpInput.click();
  await otpInput.fill("");

  await otpInput.type(
    String(otp),
    {
      delay: 100,
    }
  );

  const enteredValue =
    await otpInput.inputValue();

  if (
    !otpPattern.test(
      enteredValue
    )
  ) {
    throw new Error(
      "EMAIL_MFA_OTP_NOT_ENTERED"
    );
  }

  console.log(
    `${site.name}: email OTP entered`
  );

  const validateButton = page
    .locator(
      `${selectors.mfaValidate}:visible`
    )
    .first();

  await validateButton.waitFor({
    state: "visible",
    timeout: 20000,
  });

  await validateButton
    .scrollIntoViewIfNeeded();

  const previousUrl = page.url();

  await validateButton.click();

  await Promise.race([
    page.waitForURL(
      url =>
        url.toString() !==
        previousUrl,
      {
        timeout: 30000,
      }
    ),

    page
      .locator(
        selectors.dashboard
      )
      .first()
      .waitFor({
        state: "visible",
        timeout: 30000,
      }),

    page.waitForLoadState(
      "domcontentloaded",
      {
        timeout: 30000,
      }
    ),
  ]).catch(() => {});

  await sleep(2000);

  const nextStage =
    pageType(page.url());

  if (
    nextStage === "EMAIL_MFA"
  ) {
    const pageText = await page
      .locator("body")
      .innerText()
      .catch(() => "");

    if (
      /invalid|incorrect|expired|failed|not valid/i.test(
        pageText
      )
    ) {
      throw new Error(
        "EMAIL_MFA_CODE_REJECTED"
      );
    }

    throw new Error(
      "EMAIL_MFA_PAGE_DID_NOT_ADVANCE"
    );
  }

  return {
    completed: true,
    nextStage,
  };
}

/*
|--------------------------------------------------------------------------
| Google Authenticator TOTP
|--------------------------------------------------------------------------
*/

async function generateFreshTotp(site) {
  if (!site.totpSecretEnv) {
    throw new Error(
      "TOTP_SECRET_ENV_NOT_CONFIGURED"
    );
  }

  const secretValue =
    process.env[
      site.totpSecretEnv
    ];

  if (!secretValue) {
    throw new Error(
      "MFA_TOTP_SECRET_MISSING"
    );
  }

  const cleanedSecret =
    secretValue
      .replace(/\s+/g, "")
      .toUpperCase();

  const period = Number(
    site.totpPeriod || 30
  );

  const digits = Number(
    site.totpDigits || 6
  );

  /*
    Avoid using a code that will expire
    while Playwright is typing or submitting it.
  */

  const secondsIntoPeriod =
    Math.floor(
      Date.now() / 1000
    ) % period;

  const secondsRemaining =
    period - secondsIntoPeriod;

  if (secondsRemaining < 8) {
    console.log(
      `${site.name}: waiting for a fresh authenticator window`
    );

    await sleep(
      (secondsRemaining + 1) *
        1000
    );
  }

  const totp =
    new OTPAuth.TOTP({
      issuer:
        site.totpIssuer ||
        site.name,

      label:
        process.env[
          site.usernameEnv
        ] || site.name,

      algorithm:
        site.totpAlgorithm ||
        "SHA1",

      digits,
      period,
      secret: cleanedSecret,
    });

  const code =
    totp.generate();

  if (
    !new RegExp(
      `^[0-9]{${digits}}$`
    ).test(code)
  ) {
    throw new Error(
      "TOTP_GENERATION_FAILED"
    );
  }

  return code;
}

async function completeGoogleMfa({
  page,
  site,
  selectors,
}) {
  const otp =
    await generateFreshTotp(
      site
    );

  const digits = Number(
    site.totpDigits || 6
  );

  const otpPattern =
    new RegExp(
      `^[0-9]{${digits}}$`
    );

  console.log(
    `${site.name}: fresh Google Authenticator code generated`
  );

  const otpInput = page
    .locator(
      `${selectors.mfaCode}:visible`
    )
    .first();

  await otpInput.waitFor({
    state: "visible",
    timeout: 20000,
  });

  await otpInput
    .scrollIntoViewIfNeeded();

  await otpInput.click();
  await otpInput.fill("");

  await otpInput.type(
    String(otp),
    {
      delay: 100,
    }
  );

  const enteredValue =
    await otpInput.inputValue();

  if (
    !otpPattern.test(
      enteredValue
    )
  ) {
    throw new Error(
      "GOOGLE_MFA_CODE_NOT_ENTERED"
    );
  }

  console.log(
    `${site.name}: authenticator code entered`
  );

  const validateButton = page
    .locator(
      `${selectors.mfaValidate}:visible`
    )
    .first();

  await validateButton.waitFor({
    state: "visible",
    timeout: 20000,
  });

  await validateButton
    .scrollIntoViewIfNeeded();

  const previousUrl =
    page.url();

  await validateButton.click();

  await Promise.race([
    page.waitForURL(
      url =>
        url.toString() !==
        previousUrl,
      {
        timeout: 30000,
      }
    ),

    page
      .locator(
        selectors.dashboard
      )
      .first()
      .waitFor({
        state: "visible",
        timeout: 30000,
      }),

    page.waitForLoadState(
      "domcontentloaded",
      {
        timeout: 30000,
      }
    ),
  ]).catch(() => {});

  await sleep(2000);

  const nextStage =
    pageType(page.url());

  if (
    nextStage === "GOOGLE_MFA"
  ) {
    const pageText = await page
      .locator("body")
      .innerText()
      .catch(() => "");

    if (
      /invalid|incorrect|expired|failed|not valid/i.test(
        pageText
      )
    ) {
      throw new Error(
        "GOOGLE_MFA_CODE_REJECTED"
      );
    }

    throw new Error(
      "GOOGLE_MFA_PAGE_DID_NOT_ADVANCE"
    );
  }

  console.log(
    `${site.name}: Google Authenticator completed`
  );

  return {
    completed: true,
    nextStage,
  };
}

/*
|--------------------------------------------------------------------------
| Individual site journey
|--------------------------------------------------------------------------
*/

async function runSite(
  browser,
  site
) {
  const selectors =
    config.shared.selectors;

  const requestedMode =
    site.mode || "login";

  const started =
    Date.now();

  const startedAt =
    new Date().toISOString();

  let stage = "START";
  let page = null;
  let context = null;

  const result = {
    siteId: site.id,
    siteName: site.name,
    startedAt,
    completedAt: null,
    durationMs: 0,
    status: "DOWN",
    stage,
    error: null,
    finalUrl: "",
  };

  try {
    let username = null;
    let password = null;

    let effectiveMode =
      requestedMode;

    if (
      requestedMode === "login"
    ) {
      username =
        process.env[
          site.usernameEnv
        ];

      password =
        process.env[
          site.passwordEnv
        ];

      if (
        !username ||
        !password
      ) {
        effectiveMode =
          "availability";
      }
    }

    context =
      await browser.newContext({
        viewport: {
          width: 1440,
          height: 900,
        },

        acceptDownloads: true,
        ignoreHTTPSErrors: true,
        locale: "en-GB",
        timezoneId:
          "Africa/Lagos",

        userAgent:
          site.userAgent ||
          (
            "Mozilla/5.0 " +
            "(Windows NT 10.0; Win64; x64) " +
            "AppleWebKit/537.36 " +
            "(KHTML, like Gecko) " +
            "Chrome/141.0.0.0 " +
            "Safari/537.36"
          ),
      });

    page =
      await context.newPage();

    /*
      Initial navigation.
    */

    try {
      const navigation =
        await navigateWithRetry(
          page,
          site,
          selectors
        );

      page =
        navigation.page ||
        page;

      if (
        navigation.downloadStarted
      ) {
        result.status =
          "AVAILABLE_DOWNLOAD";

        result.stage =
          "DOWNLOAD_RESPONSE";

        result.finalUrl =
          cleanUrl(
            navigation.currentUrl ||
              site.baseUrl
          );

        return result;
      }
    } catch (error) {
      const message =
        cleanErrorMessage(error);

      if (
        site.securitySoftwareMayBlock &&
        (
          /norton/i.test(message) ||
          /blocked/i.test(message) ||
          /unsafe/i.test(message) ||
          /malicious/i.test(message) ||
          /security/i.test(message) ||
          /err_blocked_by_client/i.test(
            message
          )
        )
      ) {
        result.status =
          "SECURITY_BLOCKED";

        result.stage =
          "LOCAL_SECURITY_SOFTWARE";

        result.error =
          "Access blocked by Norton or local endpoint security.";

        return result;
      }

      throw error;
    }

    /*
      Availability-only journey.
    */

    if (
      effectiveMode ===
      "availability"
    ) {
      const recognized =
        await verifyAvailabilityPage(
          page,
          selectors
        );

      if (!recognized) {
        throw new Error(
          `PUBLIC_PAGE_NOT_RECOGNIZED:${
            new URL(
              page.url()
            ).pathname
          }`
        );
      }

      const elapsed =
        Date.now() - started;

      result.status =
        elapsed >
        Number(
          process.env
            .SLOW_THRESHOLD_MS ||
            30000
        )
          ? "SLOW"
          : "AVAILABLE";

      result.stage =
        requestedMode === "login" &&
        (!username || !password)
          ? `${recognized}_LOGIN_NOT_TESTED`
          : recognized;

      result.finalUrl =
        cleanUrl(page.url());

      return result;
    }

    /*
      Guards ensure each authentication step
      is submitted no more than once per run.
    */

    let loginSubmitted = false;
    let emailMfaSubmitted = false;
    let googleMfaSubmitted = false;

    for (
      let step = 1;
      step <= 15;
      step += 1
    ) {
      stage =
        pageType(page.url());

      result.stage = stage;

      /*
        Risk disclosure.
      */

      if (
        stage === "RISK"
      ) {
        const heading =
          page.getByText(
            /Trading\s*&\s*Investing Risk Disclosure/i
          );

        if (
          !(await visible(
            heading,
            5000
          ))
        ) {
          throw new Error(
            "RISK_PAGE_CHANGED"
          );
        }

        await page
          .locator(
            selectors.riskContinue
          )
          .click();

        await sleep(1000);
        continue;
      }

      /*
        Username and password.
      */

      if (
        stage === "LOGIN"
      ) {
        if (loginSubmitted) {
          const pageText =
            await page
              .locator("body")
              .innerText()
              .catch(() => "");

          if (
            /invalid|incorrect|failed|locked|disabled|try again/i.test(
              pageText
            )
          ) {
            throw new Error(
              "LOGIN_REJECTED"
            );
          }

          throw new Error(
            "LOGIN_PAGE_DID_NOT_ADVANCE"
          );
        }

        loginSubmitted = true;

        await page
          .locator(
            selectors.username
          )
          .fill(username);

        await page
          .locator(
            selectors.password
          )
          .fill(password);

        const previousUrl =
          page.url();

        await page
          .locator(
            selectors.signIn
          )
          .click();

        await Promise.race([
          page.waitForURL(
            url =>
              url.toString() !==
              previousUrl,
            {
              timeout: 30000,
            }
          ),

          page
            .locator(
              selectors.mfaCode
            )
            .first()
            .waitFor({
              state: "visible",
              timeout: 30000,
            }),

          page
            .locator(
              selectors.dashboard
            )
            .first()
            .waitFor({
              state: "visible",
              timeout: 30000,
            }),
        ]).catch(() => {});

        await sleep(1500);
        continue;
      }

      /*
        Google Authenticator.
      */

      if (
        stage === "GOOGLE_MFA"
      ) {
        if (
          googleMfaSubmitted
        ) {
          throw new Error(
            "GOOGLE_MFA_REPEATED_CHALLENGE"
          );
        }

        if (
          !site.totpSecretEnv
        ) {
          result.status =
            "MFA_SKIPPED";

          result.stage =
            "GOOGLE_MFA_NOT_CONFIGURED";

          result.error = null;
          break;
        }

        googleMfaSubmitted =
          true;

        result.stage =
          "GOOGLE_MFA_SUBMITTING";

        try {
          await completeGoogleMfa({
            page,
            site,
            selectors,
          });
        } catch (error) {
          result.status =
            "GOOGLE_MFA_FAILED";

          result.stage =
            "GOOGLE_MFA_FAILED";

          result.error =
            cleanErrorMessage(
              error
            );

          break;
        }

        result.stage =
          "GOOGLE_MFA_SUBMITTED";

        continue;
      }

      /*
        Email MFA.
      */

      if (
        stage === "EMAIL_MFA"
      ) {
        if (
          emailMfaSubmitted
        ) {
          throw new Error(
            "EMAIL_MFA_REPEATED_CHALLENGE"
          );
        }

        if (!site.emailMfa) {
          result.status =
            "MFA_SKIPPED";

          result.stage =
            "EMAIL_MFA_NOT_CONFIGURED";

          result.error = null;
          break;
        }

        emailMfaSubmitted =
          true;

        result.stage =
          "EMAIL_MFA_WAITING_FOR_OTP";

        try {
          await completeEmailMfa({
            page,
            site,
            selectors,
            loginStartedAt:
              startedAt,
          });
        } catch (error) {
          result.status =
            "EMAIL_MFA_FAILED";

          result.stage =
            "EMAIL_MFA_FAILED";

          result.error =
            cleanErrorMessage(
              error
            );

          break;
        }

        result.stage =
          "EMAIL_MFA_SUBMITTED";

        continue;
      }

      /*
        Dashboard verification.
      */

      const currentPath =
        new URL(
          page.url()
        ).pathname.toLowerCase();

      if (
        stage === "DASHBOARD" ||
        currentPath.endsWith(
          "/default.aspx"
        )
      ) {
        result.stage =
          "DASHBOARD_LOADING";

        const loaded =
          await waitForDashboard(
            page,
            site,
            selectors
          );

        if (loaded) {
          const elapsed =
            Date.now() - started;

          result.status =
            elapsed >
            Number(
              process.env
                .SLOW_THRESHOLD_MS ||
                300000
            )
              ? "SLOW"
              : "UP";

          result.stage =
            "DASHBOARD";

          result.error = null;
        } else {
          result.status =
            "LOGIN_SUCCESS_UNVERIFIED";

          result.stage =
            "DASHBOARD_SELECTOR_NOT_FOUND";

          result.error = null;
        }

        break;
      }

      const dashboardSelector =
        site.dashboardSelector ||
        selectors.dashboard;

      if (
        await visible(
          page.locator(
            dashboardSelector
          ),
          5000
        )
      ) {
        const elapsed =
          Date.now() - started;

        result.status =
          elapsed >
          Number(
            process.env
              .SLOW_THRESHOLD_MS ||
              300000
          )
            ? "SLOW"
            : "UP";

        result.stage =
          "DASHBOARD";

        result.error = null;
        break;
      }

      throw new Error(
        `UNKNOWN_PAGE:${
          new URL(
            page.url()
          ).pathname
        }`
      );
    }

    if (
      result.status === "DOWN"
    ) {
      throw new Error(
        "DASHBOARD_NOT_REACHED"
      );
    }
  } catch (error) {
    const cleanedError =
      cleanErrorMessage(error);

    result.error =
      cleanedError;

    if (
      /ERR_NAME_NOT_RESOLVED/i.test(
        cleanedError
      )
    ) {
      result.status =
        "DNS_FAILURE";

      result.stage =
        "DNS_RESOLUTION";
    } else if (
      /ERR_CONNECTION_TIMED_OUT|Timeout/i.test(
        cleanedError
      )
    ) {
      result.status =
        "CONNECTION_TIMEOUT";

      result.stage =
        "CONNECTION";
    } else {
      result.status =
        "DOWN";
    }

    if (page) {
      result.finalUrl =
        cleanUrl(page.url());

      await captureFailureScreenshot(
        page,
        site
      );
    }
  } finally {
    result.completedAt =
      new Date().toISOString();

    result.durationMs =
      Date.now() - started;

    if (
      !result.finalUrl &&
      page
    ) {
      result.finalUrl =
        cleanUrl(page.url());
    }

    db.save(result);

    if (context) {
      await context.close();
    }

    console.log(
      formatTerminalResult(result)
    );
  }

  return result;
}

/*
|--------------------------------------------------------------------------
| Teams and email summary
|--------------------------------------------------------------------------
*/

function summaryFacts(
  results,
  runStartedAt
) {
  const count = status =>
    results.filter(
      result =>
        result.status ===
        status
    ).length;

  const details = results
    .map(result => {
      const checked =
        result.completedAt ||
        result.startedAt;

      const lines = [
        `${statusSymbol(
          result.status
        )} ${result.siteName}`,

        `Status: ${friendlyStatus(
          result
        )}`,

        `Checked: ${lagosDate(
          checked
        )} at ${lagosTime(
          checked
        )} WAT`,

        `Duration: ${durationText(
          result.durationMs
        )}`,

        `Stage: ${result.stage}`,
      ];

      if (result.error) {
        lines.push(
          `Reason: ${result.error}`
        );
      }

      return lines.join("\n");
    })
    .join("\n\n");

  return {
    "Run date":
      lagosDate(
        runStartedAt
      ),

    "Run started":
      `${lagosTime(
        runStartedAt
      )} WAT`,

    "Run finished":
      `${lagosTime()} WAT`,

    "Sites checked":
      results.length,

    "Login successful":
      count("UP"),

    "Online, login not tested":
      count("AVAILABLE"),

    "Download response received":
      count(
        "AVAILABLE_DOWNLOAD"
      ),

    "Login accepted, dashboard unverified":
      count(
        "LOGIN_SUCCESS_UNVERIFIED"
      ),

    "MFA not configured":
      count("MFA_SKIPPED"),

    "Email OTP failed":
      count(
        "EMAIL_MFA_FAILED"
      ),

    "Google Authenticator failed":
      count(
        "GOOGLE_MFA_FAILED"
      ),

    "DNS resolution failures":
      count("DNS_FAILURE"),

    "Connection timeouts":
      count(
        "CONNECTION_TIMEOUT"
      ),

    "Blocked by local security software":
      count(
        "SECURITY_BLOCKED"
      ),

    "Online but slow":
      count("SLOW"),

    "Application checks failed":
      count("DOWN"),

    Results: details,
  };
}

/*
|--------------------------------------------------------------------------
| Main execution
|--------------------------------------------------------------------------
*/

async function main() {
  const runStartedAt =
    new Date().toISOString();

  const results = [];

  const enabledSites =
    config.sites.filter(
      site => site.enabled
    );

  if (!enabledSites.length) {
    console.log(
      "No websites are enabled in config/sites.json."
    );

    return;
  }

  const browser =
    await chromium.launch({
      headless:
        String(
          process.env.HEADLESS
        ).toLowerCase() !==
        "false",
    });

  try {
    for (
      const site of enabledSites
    ) {
      const result =
        await runSite(
          browser,
          site
        );

      results.push(result);

      await sleep(
        Number(
          process.env
            .SITE_DELAY_MS ||
            15000
        )
      );
    }
  } finally {
    await browser.close();
  }

  const shouldSendSummary =
    String(
      process.env
        .SUMMARY_EVERY_RUN
    ).toLowerCase() ===
    "true";

  if (shouldSendSummary) {
    const hasFailure =
      results.some(result =>
        [
          "DOWN",
          "EMAIL_MFA_FAILED",
          "GOOGLE_MFA_FAILED",
          "DNS_FAILURE",
          "CONNECTION_TIMEOUT",
        ].includes(
          result.status
        )
      );

    await sendTeams(
      "eTrade Monitor Run Summary",

      summaryFacts(
        results,
        runStartedAt
      ),

      hasFailure
        ? "attention"
        : "good"
    ).catch(error => {
      console.error(
        `Summary notification failed: ${
          cleanErrorMessage(error)
        }`
      );
    });
  }
}

main().catch(error => {
  console.error(
    `Monitor failed: ${
      cleanErrorMessage(error)
    }`
  );

  process.exit(1);
});