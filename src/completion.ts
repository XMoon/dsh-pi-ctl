import type { Command, Option } from 'commander'
import { delegationRoute, tuiShortcuts } from './delegation.js'

export const completionShells = ['bash', 'zsh', 'fish'] as const
export type CompletionShell = typeof completionShells[number]

function optionsFor(command: Command): Map<string, Option> {
  const options = new Map<string, Option>()
  for (let node: Command | null = command; node; node = node.parent) {
    for (const option of node.createHelp().visibleOptions(node)) {
      for (const flag of [option.long, option.short]) {
        if (flag && !options.has(flag)) options.set(flag, option)
      }
    }
  }
  return options
}

// Scan only completed words. Commander remains responsible for execution and validation.
export function completionCandidates(root: Command, shell: CompletionShell, prefix: string, words: string[]): string[] {
  let node = root
  let positionals = 0
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--') return []
    if (node === root && delegationRoute(root, [word])?.implicit === false) return []
    if (word.startsWith('-')) {
      const flag = word.split('=', 1)[0]!
      if (['-h', '--help', '-V', '--version'].includes(flag)) return []
      const option = optionsFor(node).get(flag)
      if (!option) return []
      if (option.required && !word.includes('=')) {
        if (shell === 'bash' && words[i + 1] === '=') i++
        if (++i >= words.length) return []
      }
    } else {
      const children = node.createHelp().visibleCommands(node)
      const child = children.find(command => command.name() === word || command.aliases().includes(word))
      if (child) {
        if (!node.commands.includes(child)) return [] // implicit help
        node = child
        positionals = 0
      } else if (node.commands.length) return []
      else positionals++
    }
  }
  const candidates = prefix.startsWith('-')
    ? [...optionsFor(node).keys(), ...(node === root ? tuiShortcuts : [])]
    : node.parent === root && node.name() === 'completion' && positionals === 0
      ? [...completionShells]
      : node.createHelp().visibleCommands(node).flatMap(command => [command.name(), ...command.aliases()])
  return [...new Set(candidates)].filter(candidate => candidate.startsWith(prefix))
}

export const completionScripts: Record<CompletionShell, string> = {
  bash: `_dsh_pi_ctl_complete() {
  local item
  COMPREPLY=()
  while IFS= read -r item; do
    COMPREPLY+=("$item")
  done < <(command dsh-pi-ctl __complete -- bash "$2" "\${COMP_WORDS[@]:1:COMP_CWORD-1}")
}
complete -F _dsh_pi_ctl_complete dsh-pi-ctl
`,
  zsh: `_dsh_pi_ctl_complete() {
  local -a previous candidates
  local i
  for ((i = 2; i < CURRENT; i++)); do
    previous+=("$words[i]")
  done
  candidates=("\${(@f)$(command dsh-pi-ctl __complete -- zsh "$PREFIX" "\${previous[@]}")}")
  compadd -a candidates
}
compdef _dsh_pi_ctl_complete dsh-pi-ctl
`,
  fish: `function __dsh_pi_ctl_complete
    set -l previous (commandline -opc)
    set -l current (commandline -ct)
    command dsh-pi-ctl __complete -- fish "$current" $previous[2..-1]
end
complete -c dsh-pi-ctl -f -a '(__dsh_pi_ctl_complete)'
`,
}
