import {
  LoginThrottleCheck,
  LoginThrottleFail,
  LoginThrottleHit,
  LoginThrottleReset,
  LoginThrottleSize,
  LoginThrottleSuccess,
} from "./LoginThrottle";

describe("LoginThrottle", () => {
  beforeEach(() => {
    LoginThrottleReset();
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
    LoginThrottleReset();
  });

  it("allows attempts up to the limit and then blocks with an extended retry hint", () => {
    for (let i = 0; i < 3; i++) {
      expect(LoginThrottleHit("login:ip:user", 3)).toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
    }
    const blocked = LoginThrottleHit("login:ip:user", 3);
    expect(blocked.allowed).toBe(false);
    // The first strike doubles the 60 s window.
    expect(blocked.retryAfterSeconds).toBe(120);
  });

  it("tracks each key independently", () => {
    expect(LoginThrottleHit("login:ip-a:user", 1).allowed).toBe(true);
    expect(LoginThrottleHit("login:ip-a:user", 1).allowed).toBe(false);
    expect(LoginThrottleHit("login:ip-b:user", 1).allowed).toBe(true);
    expect(LoginThrottleHit("password:user-1", 1).allowed).toBe(true);
  });

  it("opens a new window once the backed-off window elapsed", () => {
    expect(LoginThrottleHit("login:ip:user", 1, 60).allowed).toBe(true);
    const blocked = LoginThrottleHit("login:ip:user", 1, 60);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(120);

    // Still blocked inside the backoff window (the attempt extends it).
    jest.setSystemTime(new Date("2026-01-01T00:00:30Z"));
    expect(LoginThrottleHit("login:ip:user", 1, 60).allowed).toBe(false);

    // A new window opens (and resets the strikes) once it elapsed.
    jest.setSystemTime(new Date("2026-01-01T00:04:31Z"));
    expect(LoginThrottleHit("login:ip:user", 1, 60).allowed).toBe(true);
  });

  it("backs off exponentially, monotonically and capped at 900 s", () => {
    expect(LoginThrottleHit("login:ip:brute", 1).allowed).toBe(true);
    const retries: number[] = [];
    for (let i = 0; i < 6; i++) {
      retries.push(LoginThrottleHit("login:ip:brute", 1).retryAfterSeconds);
    }
    // 2^1..2^6 of the 60 s window, capped at 900 s.
    expect(retries).toEqual([120, 240, 480, 900, 900, 900]);
    for (let i = 1; i < retries.length; i++) {
      expect(retries[i]).toBeGreaterThanOrEqual(retries[i - 1]);
    }
    expect(Math.max(...retries)).toBeLessThanOrEqual(900);
  });

  it("bounds the number of tracked windows under a flood of distinct keys", () => {
    for (let i = 0; i < 10_500; i++) {
      LoginThrottleHit(`login:flood:${i}`, 3);
    }
    expect(LoginThrottleSize()).toBeLessThanOrEqual(10_000);
  });

  it("prunes expired windows incrementally", () => {
    for (let i = 0; i < 10; i++) {
      LoginThrottleHit(`login:prune:${i}`, 3);
    }
    expect(LoginThrottleSize()).toBe(10);

    // Past the window, one call walks the bounded prune batch and drops the
    // expired windows before inserting the new one.
    jest.setSystemTime(new Date("2026-01-01T00:01:01Z"));
    LoginThrottleHit("login:prune:fresh", 3);
    expect(LoginThrottleSize()).toBe(1);
  });

  it("only counts failures and clears the window on success", () => {
    const key = "login:ip:success";
    // Check never records an attempt: repeated checks stay allowed.
    expect(LoginThrottleCheck(key, 3).allowed).toBe(true);
    expect(LoginThrottleCheck(key, 3).allowed).toBe(true);

    // Failures below the limit are allowed.
    expect(LoginThrottleFail(key, 3).allowed).toBe(true);
    expect(LoginThrottleFail(key, 3).allowed).toBe(true);
    expect(LoginThrottleCheck(key, 3)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });

    LoginThrottleSuccess(key);
    expect(LoginThrottleCheck(key, 3).allowed).toBe(true);

    // After a success the count starts from zero again: a full set of
    // failures is allowed before the limit is reached.
    for (let i = 0; i < 3; i++) {
      expect(LoginThrottleFail(key, 3).allowed).toBe(true);
    }
    expect(LoginThrottleFail(key, 3).allowed).toBe(false);
  });

  it("allows a check below the limit and blocks with backoff once the limit is reached", () => {
    const key = "login:ip:at-limit";
    expect(LoginThrottleFail(key, 3).allowed).toBe(true);
    expect(LoginThrottleFail(key, 3).allowed).toBe(true);

    // Below the limit: checks are allowed and do not increment the count.
    expect(LoginThrottleCheck(key, 3)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(LoginThrottleCheck(key, 3)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });

    // Reaching the limit with failures is still allowed; the next attempt
    // is the one that gets blocked.
    expect(LoginThrottleFail(key, 3).allowed).toBe(true);

    // At the limit, checks block and extend the backoff without incrementing
    // the failure count.
    const blocked = LoginThrottleCheck(key, 3);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(120);

    const blockedAgain = LoginThrottleCheck(key, 3);
    expect(blockedAgain.allowed).toBe(false);
    expect(blockedAgain.retryAfterSeconds).toBe(240);

    // The count stayed at the limit, so a failure now exceeds it.
    expect(LoginThrottleFail(key, 3).allowed).toBe(false);
  });
});
