import { serveEbayCallback } from "../../../../../infrastructure/ebay/callbackRoute";

export function GET(request: Request) { return serveEbayCallback(request, "callback"); }
