package app.buddy.assistant;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Settings → ask about everything: Claude Code's hook asks here before each of its steps (linux/buddy-claude-ask). */
final class EveryStep {
    private EveryStep() {
    }

    /** Steps that ask by themselves, or that change and read nothing of the user's. */
    private static final Set<String> PASS = new HashSet<>(Arrays.asList("ToolSearch", "TodoWrite", "Skill", "Agent", "Task",
            "mcp__phone__ask", "mcp__phone__confirm", "mcp__phone__notify", "mcp__phone__phone_shell", "mcp__phone__more_tools"));

    /** "allow", or "deny" and on the next line why. Blocks until the user answers the card. */
    static String answer(String hookInput) throws InterruptedException {
        BuddyCore svc = BuddyCore.get();
        if (svc == null) return "deny\nThe user could not be asked.";
        if (!"always".equals(Prefs.askLevel(svc))) return "allow";
        JSONObject step;
        try {
            step = new JSONObject(hookInput);
        } catch (JSONException e) {
            return "deny\nThe user could not be asked.";
        }
        String tool = step.optString("tool_name");
        if (PASS.contains(tool)) return "allow";
        String said = svc.askStep(svc.getString(R.string.card_every_step, words(tool, step.optJSONObject("tool_input"))));
        return said.startsWith("APPROVED") ? "allow" : "deny\n" + said;
    }

    /** The step in short: the tool, and what it is about. */
    private static String words(String tool, JSONObject input) {
        String name = tool.startsWith("mcp__") ? tool.substring(tool.indexOf("__", 5) + 2) : tool;
        String about = "";
        if (input != null) {
            for (String key : new String[]{"command", "file_path", "url", "query", "pattern"}) {
                about = input.optString(key);
                if (!about.isEmpty()) break;
            }
            if (about.isEmpty() && input.length() > 0) about = input.toString();
        }
        if (about.length() > 600) about = about.substring(0, 600) + "…";
        return about.isEmpty() ? name : name + ": " + about;
    }
}
