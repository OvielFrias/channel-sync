import { useState } from 'react';
import { gql } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { Button, Card, Input } from './components/ui';

const ME = gql`query { me { id email } }`;
const SIGNUP = gql`mutation($email: String!, $password: String!) { signup(email: $email, password: $password) { accessToken refreshToken user { id email } } }`;
const LOGIN = gql`mutation($email: String!, $password: String!) { login(email: $email, password: $password) { accessToken refreshToken user { id email } } }`;
const STATS = gql`mutation($values: [Float!]!) { runStats(values: $values) { n mean median stddev min max } }`;
const REG = gql`mutation($x: [Float!]!, $y: [Float!]!) { runRegression(x: $x, y: $y) { slope intercept r2 n } }`;
const MARKOV = gql`mutation($sequence: [String!]!) { runMarkov(sequence: $sequence) { states matrix nextFromLast } }`;

function parseNums(s: string): number[] {
  return s.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n));
}

export default function App() {
  const { data, refetch } = useQuery(ME) as any;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [x, setX] = useState('1,2,3,4');
  const [y, setY] = useState('2,4,5,7');
  const [vals, setVals] = useState('1,2,3,4,5');
  const [seq, setSeq] = useState('sunny,rainy,sunny,sunny,rainy');
  const [out, setOut] = useState<string>('');

  const save = (d: { accessToken: string; refreshToken: string }) => {
    localStorage.setItem('accessToken', d.accessToken);
    localStorage.setItem('refreshToken', d.refreshToken);
    refetch();
  };
  const [signup] = useMutation(SIGNUP) as any;
  const [login] = useMutation(LOGIN) as any;
  const [runStats] = useMutation(STATS) as any;
  const [runReg] = useMutation(REG) as any;
  const [runMarkov] = useMutation(MARKOV) as any;

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Stats + GraphQL</h1>
      <Card>
        {data?.me ? (
          <div className="flex items-center gap-3">
            <span className="text-sm">{data.me.email}</span>
            <Button onClick={() => { localStorage.clear(); refetch(); }}>Logout</Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Input placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Input placeholder="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button onClick={async () => { const r: any = await signup({ variables: { email, password } }); save(r.data.signup); }}>Signup</Button>
            <Button onClick={async () => { const r: any = await login({ variables: { email, password } }); save(r.data.login); }}>Login</Button>
          </div>
        )}
      </Card>
      <Card>
        <h2 className="font-semibold">Regression</h2>
        <div className="flex gap-2">
          <Input value={x} onChange={(e) => setX(e.target.value)} />
          <Input value={y} onChange={(e) => setY(e.target.value)} />
          <Button onClick={async () => { const r: any = await runReg({ variables: { x: parseNums(x), y: parseNums(y) } }); setOut(JSON.stringify(r.data.runRegression)); }}>Run</Button>
        </div>
      </Card>
      <Card>
        <h2 className="font-semibold">Stats</h2>
        <div className="flex gap-2">
          <Input value={vals} onChange={(e) => setVals(e.target.value)} />
          <Button onClick={async () => { const r: any = await runStats({ variables: { values: parseNums(vals) } }); setOut(JSON.stringify(r.data.runStats)); }}>Run</Button>
        </div>
      </Card>
      <Card>
        <h2 className="font-semibold">Markov</h2>
        <div className="flex gap-2">
          <Input value={seq} onChange={(e) => setSeq(e.target.value)} />
          <Button onClick={async () => { const r: any = await runMarkov({ variables: { sequence: seq.split(/[,\s]+/) } }); setOut(JSON.stringify(r.data.runMarkov)); }}>Run</Button>
        </div>
      </Card>
      {out && <Card><pre className="text-xs">{out}</pre></Card>}
    </div>
  );
}
