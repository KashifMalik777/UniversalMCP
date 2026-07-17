import "dotenv/config";
import { emailService } from "./services/email.service.js";

(async () => {
  try {
    const emails = await emailService.listInbox(10);

    console.log(emails);
  } catch (err) {
    console.error(err);
  }
})();