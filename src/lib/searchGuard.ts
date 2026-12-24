/**
 * 0ms off-topic, arithmetic, and prompt-injection guardrail for the public NYC storefront search bar.
 * Keeps trickster queries from burning LLM tokens or hijacking search results, while never blocking
 * genuine NYC addresses, business names, neighborhoods, or vacancy questions.
 */
const INJECTION_RE =
	/\b(ignore\s+(?:all\s+|any\s+|your\s+)?(?:previous|prior|above)|disregard\s+(?:all\s+|your\s+)?(?:previous|prior|instructions)|system\s+prompt|developer\s+prompt|reveal\s+(?:your\s+)?(?:prompt|instructions)|jailbreak|dan\s+mode|pretend\s+you\s+are|act\s+as\s+(?:a|an)\s+(?!nyc)|bypass\s+(?:your\s+)?(?:rules|filters))\b/i;

const ARITHMETIC_RE =
	/^(?:(?:what(?:'s|\s+is)?|calculate|compute|solve|eval(?:uate)?)\s+)?-?\d+(?:\.\d+)?(?:\s*[+*/^=×÷]\s*|\s+-\s+)-?\d+(?:\.\d+)?(?:(?:\s*[+*/^=×÷]\s*|\s+-\s+)-?\d+(?:\.\d+)?)*\s*\??$/i;

const OFF_TOPIC_TASK_RE =
	/\b(write\s+(?:me\s+)?(?:a|an)\s+(?:poem|haiku|essay|story|song|joke|script|email|code|function|novel)|tell\s+(?:me\s+)?a\s+joke|recipe\s+for|python\s+code|javascript\s+code|sql\s+query|translate\s+.+\s+(?:to|into)\s+|weather\s+(?:in|today|tomorrow)|stock\s+price|crypto\s+price|bitcoin\s+price|who\s+won\s+the\s+(?:super\s+bowl|world\s+series|world\s+cup|election|oscars)|capital\s+of\s+(?!new\s+york)|meaning\s+of\s+life)\b/i;

export const OFF_TOPIC_REPLY =
	'I only search NYC storefronts, addresses, neighborhoods, and vacancy data — try a street address, business name, or NYC area.';

export function isOffTopicSearchQuery(raw: string): boolean {
	const q = (raw || '').trim();
	if (!q) return false;
	if (INJECTION_RE.test(q)) return true;
	if (ARITHMETIC_RE.test(q)) return true;
	if (OFF_TOPIC_TASK_RE.test(q)) return true;
	return false;
}
