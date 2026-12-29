import { listen } from "../relay.ts";

const server = await listen(process.argv[2]!, {
  android: (...delivery) => process.send!(delivery),
});
process.once("disconnect", () => server.close());
process.send!("ready");
