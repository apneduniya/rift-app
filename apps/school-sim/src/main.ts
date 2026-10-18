import { startSchoolSim } from "./index.js";

/**
 * `pnpm --filter @rift/school-sim dev`: the fake MIMS and SLS on fixed local ports. The worker
 * maps the real origins to these with BROWSER_DEV_ORIGINS (printed below; development only).
 */
const sim = await startSchoolSim({
  vlePort: Number(process.env["SCHOOL_SIM_VLE_PORT"] ?? 4820),
  idpPort: Number(process.env["SCHOOL_SIM_IDP_PORT"] ?? 4821),
  // Behind tunnels (a Boat VM's live check): the addresses browsers use.
  ...(process.env["SCHOOL_SIM_VLE_PUBLIC_URL"]
    ? { vlePublicUrl: process.env["SCHOOL_SIM_VLE_PUBLIC_URL"] }
    : {}),
  ...(process.env["SCHOOL_SIM_IDP_PUBLIC_URL"]
    ? { idpPublicUrl: process.env["SCHOOL_SIM_IDP_PUBLIC_URL"] }
    : {}),
});
const map = {
  "https://vle.learning.moe.edu.sg": sim.vleUrl,
  "https://idp.mims.moe.gov.sg": sim.idpUrl,
};
process.stdout.write(
  `school-sim: SLS ${sim.vleUrl}, MIMS ${sim.idpUrl}, fake phone ${sim.idpUrl}/phone\nBROWSER_DEV_ORIGINS='${JSON.stringify(map)}'\n`,
);
