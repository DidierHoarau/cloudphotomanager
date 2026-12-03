import { Span } from "@opentelemetry/sdk-trace";
import * as bcrypt from "bcrypt";
import { v4 as uuidv4 } from "uuid";
import { User } from "../model/User";

// A throwaway hash compared for unknown usernames so a failed login costs the
// same bcrypt work whether or not the account exists (no timing oracle).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(uuidv4(), 10);

export async function UserPasswordSetPassword(
  context: Span,
  user: User,
  password: string
): Promise<void> {
  const salt = await bcrypt.genSalt(10);
  user.passwordEncrypted = await bcrypt.hash(password, salt);
}

export async function UserPasswordCheckPassword(
  context: Span,
  user: User,
  password: string
): Promise<boolean> {
  return await bcrypt.compare(password, user.passwordEncrypted);
}

// Burns one bcrypt comparison so an unknown user takes as long as a wrong
// password on a known user. Always resolves false.
export async function UserPasswordDummyCheckPassword(
  password: string,
): Promise<boolean> {
  await bcrypt.compare(password || "", DUMMY_PASSWORD_HASH);
  return false;
}
