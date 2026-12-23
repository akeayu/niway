import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SmtpIdentityDelivery } from "../src/platform/postgres-runtime.js";

type CapturedMessage = { raw: string };
const messages: CapturedMessage[] = [];
let server: ReturnType<typeof createServer>;
let port = 0;

function reply(socket: Socket, value: string) {
  socket.write(value + "\r\n");
}

describe("MYFIN SMTP identity delivery integration", () => {
  beforeAll(async () => {
    server = createServer(socket => {
      let pending = "";
      let inData = false;
      let data = "";
      let authStep = 0;
      reply(socket, "220 localhost MYFIN test SMTP");
      socket.on("data", chunk => {
        pending += chunk.toString("utf8");
        while (pending.includes("\r\n")) {
          const boundary = pending.indexOf("\r\n");
          const line = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          if (inData) {
            if (line === ".") { messages.push({ raw: data }); data = ""; inData = false; reply(socket, "250 2.0.0 message accepted"); }
            else data += (line.startsWith("..") ? line.slice(1) : line) + "\r\n";
            continue;
          }
          const command = line.toUpperCase();
          if (command.startsWith("EHLO ") || command.startsWith("HELO ")) socket.write("250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 1048576\r\n");
          else if (command.startsWith("AUTH PLAIN")) {
            if (command === "AUTH PLAIN") { reply(socket, "334 "); authStep = 1; }
            else reply(socket, "235 2.7.0 authenticated");
          } else if (authStep === 1) { reply(socket, "235 2.7.0 authenticated"); authStep = 0; }
          else if (command === "AUTH LOGIN") { reply(socket, "334 VXNlcm5hbWU6"); authStep = 2; }
          else if (authStep === 2) { reply(socket, "334 UGFzc3dvcmQ6"); authStep = 3; }
          else if (authStep === 3) { reply(socket, "235 2.7.0 authenticated"); authStep = 0; }
          else if (command.startsWith("MAIL FROM:")) reply(socket, "250 2.1.0 sender accepted");
          else if (command.startsWith("RCPT TO:")) reply(socket, "250 2.1.5 recipient accepted");
          else if (command === "DATA") { inData = true; reply(socket, "354 end with <CRLF>.<CRLF>"); }
          else if (command === "RSET" || command === "NOOP") reply(socket, "250 2.0.0 ok");
          else if (command === "QUIT") { reply(socket, "221 2.0.0 bye"); socket.end(); }
          else reply(socket, "250 2.0.0 ok");
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("SMTP test server did not bind a TCP port.");
    port = address.port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  it("verifies SMTP authentication and sends verification and recovery messages", async () => {
    const delivery = new SmtpIdentityDelivery({host:"127.0.0.1",port,secure:false,user:"myfin-test-user",password:"myfin-test-password",from:"no-reply@myfin.test"});
    await delivery.verify();
    await delivery.sendVerification("owner@myfin.test","123456","2026-12-13T18:00:00.000Z");
    await delivery.sendRecovery("owner@myfin.test","654321","2026-12-13T18:10:00.000Z");
    delivery.close();
    expect(messages).toHaveLength(2);
    const verification=messages[0]!.raw.replace(/=\r\n/g,"");
    const recovery=messages[1]!.raw.replace(/=\r\n/g,"");
    expect(verification).toContain("To: owner@myfin.test");
    expect(verification).toContain("Subject: Verify your MYFIN account");
    expect(verification).toContain("123456");
    expect(verification).toContain("2026-12-13T18:00:00.000Z");
    expect(recovery).toContain("Subject: MYFIN account recovery");
    expect(recovery).toContain("654321");
    expect(recovery).toContain("2026-12-13T18:10:00.000Z");
  },15000);
});
