require('dotenv').config(); 
const sleep = milliseconds =>
  new Promise(resolve => {
    setTimeout(resolve, milliseconds);
  });

async function fetchWithRetry(
  url,
  options,
  maximumAttempts = 3
) {
  let lastError = null;

  for (
    let attempt = 1;
    attempt <= maximumAttempts;
    attempt += 1
  ) {
    try {
      return await fetch(url, options);
    } catch (error) {
      lastError = error;

      const code =
        error?.cause?.code ||
        "UNKNOWN";

      console.log(
        `Teams notification attempt ${attempt} failed: ${code}`
      );

      if (attempt < maximumAttempts) {
        const delay =
          attempt * 10000;

        console.log(
          `Retrying Teams notification in ${
            delay / 1000
          } seconds`
        );

        await sleep(delay);
      }
    }
  }

  throw lastError;
}
const {sendTeams}=require('./teams'); sendTeams('eTrade monitor test',{Status:'Teams connection is working','Lagos time':new Date().toLocaleString('en-GB',{timeZone:'Africa/Lagos'})},'good').then(()=>console.log('Teams test sent')).catch(e=>{console.error(e);process.exit(1)});