import { setGlobalOptions } from "firebase-functions/v2";

setGlobalOptions({ region: "asia-south1", maxInstances: 10 });

export { checkName }      from "./handlers/checkName.js";
export { startSession }   from "./handlers/startSession.js";
export { registerKey }    from "./handlers/registerKey.js";
export { rotateKey }      from "./handlers/rotateKey.js";
export { submitScore }    from "./handlers/submitScore.js";
export { submitSentinel } from "./handlers/submitSentinel.js";
