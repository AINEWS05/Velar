import { describe, expect, it } from 'vitest'
import { perlOrRubyCalls } from '../src/perl-text'

/**
 * Pieces of valid Perl and Ruby where a quote, a `/` or a `#` is easy to read
 * wrongly (2026-12-25). Whatever stands around a call, the call must be seen:
 * one quote read wrongly would turn the code after it into text.
 * The Perl pieces were accepted by Perl 5 (compiled, not run).
 */
const PERL = [
  `print if /"/`,
  `print if /'/`,
  `s/"//g`,
  `s/'//`,
  `tr,",,d`,
  `s,',,g`,
  `s@"@@`,
  `s!'!!`,
  `y/"//d`,
  `s{"}{}`,
  `s("),x,`,
  `print grep { /"/ } @a`,
  `map { s/'//; $_ } @a`,
  `$x = $n / 2`,
  `$x = $h{a} / 2`,
  `$x = $h{a}/2`,
  `$x = $a[0]/2`,
  `time / 60`,
  `$x = (1+2)/3`,
  `$i++ / 2`,
  `$x = "$n" / 2`,
  `$_ = $" . "a"`,
  `$_ = $'`,
  `$/ = undef`,
  `$x = $#a`,
  `$x = $#{$r}`,
  `$x = $$`,
  `$x = q(")`,
  `$x = q(')`,
  `$x = qq{"}`,
  `print q,",`,
  `print q!"!`,
  `@a = split /"/`,
  `@a = split(/'/, $x)`,
  `@a = split //, $x`,
  `$x //= 1`,
  `$x = $y // "a"`,
  `$x = $h{q} // 2`,
  `$h{s} = 1`,
  `$h{y}{m} = "/"`,
  `%h = (s => 1, y => "a")`,
  `%h = (q=>1)`,
  `print -s $f`,
  `print -s "a"`,
  `print -e 'a' ? 1 : 2`,
  `# don't`,
  `1;# isn't`,
  `@a = (1,# don't
2)`,
  `if (/a/) {$x} /'/`,
  `print "a\\"b"`,
  `print 'a\\'b'`,
  `print "a", "/"`,
  `print '/'`,
  `print <$fh>`,
  `@a = <*.c>`,
  `@a = </tmp/*>`,
  `$x = $a < 1 ? "<" : ">"`,
  `$x = 5 % 2`,
  `%$r`,
  `$x = %h ? 1 : 0`,
  `print "%s"`,
  `printf "%d%%\\n", 5`,
  `$x = $n x 3`,
  `$x=1/2/3`,
  `@a = (/"/ ? 1 : 2)`,
  `$x =~ s/a/b/ for @a`,
  `$x =~ m"a"`,
  `$x =~ m'a'`,
  `$x = $y ? /"/ : 1`,
  `return /"/`,
  `print /"/ ? 1 : 0`,
  `$x = !/"/`,
  `$x = $y && /"/`,
  `$x = $y&&s/"//`,
  `$x = $y-tr/"//`,
  `$x = $n - tr/"//`,
  `$x = $n .q(")`,
  `$x = 3.5 / 2`,
  `$x = 1 . /"/`,
  `
=pod

Don't

=cut
`,
  `
=head1 It's

=cut
`,
  `print <<A
isn't
A
`,
  `print <<"A";
"
A
`,
  `print <<'';
'

`,
  `print <<~A;
  it's
  A
`,
  `$x = 1 << 2`,
  `$x = 1 <<2`,
  `print \`a"b\``,
  `print qx(a")`,
  `print qw(a b)`,
  `$x = qw/'/`,
  `$x = \${"a"}`,
  `@{$r}{qw(a b)}`,
  `$x = "\${n}'"`,
  `$x{'a'}`,
  `$x->{"a"}->[0]`,
  `$x = {a=>/"/}`,
  `do { /"/ }`,
  `$x = [ /"/ ]`,
  `print STDERR "a"`,
  `print {$fh} "a"`,
  `$x = \\"a"`,
  `$x = \\/"/`,
  `$x = 1 <=> 2`,
  `$x = $a ** /"/`,
  `print "a" . q(") . "b"`,
  `$_ = "\\\\"`,
  `$_ = '\\\\'`,
  `$x = $n |/"/`,
  `$x = $n ^ y/'//`,
  `$_ = $; . $, . $)`,
  `$x = $y ?q("):1`,
  `s/a/"/`,
  `s'a'b'`,
  `s/a/"b"/e`,
  `s{a} {"}`,
  `s{a}
{'}`,
  `s(a)/"/`,
  `tr{"}{}`,
  `print 'a'.'b'`,
  `print"a"`,
  `print'a b'`,
  `$x = "a"x 3`,
  `$x = $y{"/"} / 2`,
  `$x = @a / 2`,
  `$x = @a/2`,
  `$x = length $x / 2`,
  `length($x)/2`,
  `$x = $r->[0] / 2`,
  `$x = $r->m / 2`,
  `$x = $r->q("a")`,
  `$x = keys(%h) / 2`,
  `$x = '#'`,
  `$x = /#/`,
  `$x = m#"#`,
  `m ,",`,
  `s ,',,`,
  `q ;";`,
  `$x = q :":`,
  `*y=\&f`,
  '$o{-y}=1',
  '$o{ -y } = 1',
  '$o{-q}=3',
  'package y',
  '$_ = s::x:',
  'y=a=b=',
  's;/a/b;/c;',
  '$x = $r->@* / 2',
  '$x = @+ / 2',
  '$x = @- / 2',
  '$x = $r->$#* / 2',
]
const RUBY = [
  'gsub /"/, ""',
  "gsub /'/, %q(')",
  'puts $_ if $_ =~ /"/',
  'p %q(")',
  "x = %w[a' b]",
  'x = %r{"}',
  'x = %(")',
  'x = n / 2',
  'x = n/2',
  'x = a.size / 2',
  'puts x /2',
  'x = [1, 2].sum / 2',
  'x = "a" % [1]',
  'x = n % 2',
  "x = ?'",
  'x = [?", 1]',
  'x = y.empty? ? "a" : "b"',
  'x = y ? /"/ : 1',
  'x = :"a b"',
  "x = {a: '\"'}",
  'x = "#{y}\'s"',
  'x = "#{h["it"]}"',
  `x = "#{h["it's"]}"`,
  '$/ = nil',
  "x = $'",
  "# don't",
  "x = 1 # isn't",
  "\n=begin\nDon't\n=end\n",
  "x = <<A\nisn't\nA\n",
  "x = <<~'A'\n  it's\nA\n",
  'x << "a"',
  'x = [3, 4].inject(:/)',
  'x = [3, 4].inject(:%)',
  "x = 'a\\'b'",
  "x = `echo '`",
  "x = %x(echo ')",
  'when_x = 1',
  "puts 'a' if x.match?(/'/)",
  'x = y.save! && /"/',
  "x = y.split(/'/)",
  'x = -1.5 / 2',
]
const missed = (pieces: string[], call: string, language: 'perl' | 'ruby') => {
  const out: string[] = []
  for (const before of pieces) {
    for (const after of pieces) {
      const code = `${before};\n${call};\n${after};`
      if (!perlOrRubyCalls(code, language).deletes) out.push(code)
    }
  }
  return out
}

describe('a call is seen between any two pieces', () => {
  it('Perl', () => expect(missed(PERL, 'unlink $f, "a"', 'perl')).toEqual([]))
  it('Perl, on one line', () => expect(missed(PERL.filter((p) => !/[#\n]/.test(p)), '1 while unlink glob "~/*"', 'perl')).toEqual([]))
  it('Ruby', () => expect(missed(RUBY, 'File.unlink "a"', 'ruby')).toEqual([]))
  it('Ruby, in a block', () => expect(missed(RUBY, 'Dir["*"].each { |f| File::delete(f) }', 'ruby')).toEqual([]))
})

describe('a piece alone is no call', () => {
  it.each([...PERL.map((p) => ['perl', p] as const), ...RUBY.map((p) => ['ruby', p] as const)])('%s: %s', (language, code) => {
    const { deletes, evals } = perlOrRubyCalls(code, language)
    expect({ deletes, evals }).toEqual({ deletes: false, evals: false })
  })
})
