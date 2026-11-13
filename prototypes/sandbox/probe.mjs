// Attempts one operation and prints a JSON line saying whether it succeeded.
// The check script copies this file into the sandbox's temporary directory and
// runs it both inside and outside the sandbox.
//
// Usage: node probe.mjs <tcp host port | dns-lookup name | dns-resolve name |
//                        read path | readdir path | write path>

import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";

const [mode, ...args] = process.argv.slice(2);

function report(outcome, detail) {
    console.log(JSON.stringify({ outcome, detail }));
}

function failure(error) {
    report("failed", `${error.code ?? error.name}: ${error.message}`);
}

function tcp(host, port) {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port: Number(port), timeout: 5000 });
        socket.once("connect", () => {
            report(
                "succeeded",
                `connected to ${host}:${port} from ${socket.localAddress}:${socket.localPort}`,
            );
            socket.destroy();
            resolve();
        });
        socket.once("timeout", () => {
            report("failed", `timed out connecting to ${host}:${port}`);
            socket.destroy();
            resolve();
        });
        socket.once("error", (error) => {
            failure(error);
            resolve();
        });
    });
}

try {
    switch (mode) {
        case "tcp":
            await tcp(args[0], args[1]);
            break;
        case "dns-lookup": {
            // getaddrinfo(3), which asks mDNSResponder over a mach port.
            const { address } = await dns.lookup(args[0]);
            report("succeeded", `${args[0]} -> ${address}`);
            break;
        }
        case "dns-resolve": {
            // c-ares, which sends UDP queries to the nameservers in /etc/resolv.conf.
            const addresses = await dns.resolve4(args[0]);
            report("succeeded", `${args[0]} -> ${addresses.join(", ")}`);
            break;
        }
        case "read": {
            const data = fs.readFileSync(args[0]);
            report("succeeded", `read ${data.length} bytes`);
            break;
        }
        case "readdir": {
            const entries = fs.readdirSync(args[0]);
            report("succeeded", `listed ${entries.length} entries`);
            break;
        }
        case "write": {
            fs.writeFileSync(args[0], "written by probe.mjs\n");
            report("succeeded", `wrote ${args[0]}`);
            break;
        }
        default:
            throw new Error(`unknown probe mode: ${mode}`);
    }
} catch (error) {
    failure(error);
}
