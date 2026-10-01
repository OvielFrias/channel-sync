import { Card } from "../../@/components/ui/card"
import { ChartContainer, type ChartConfig ,ChartTooltip, ChartTooltipContent} from "../../@/components/ui/chart"
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts"

// 1. Runtime object (valid JS)
export const chart_type = {
  Up: 0,
} as const;

// 2. Erased type definition
export type chart_type = typeof chart_type[keyof typeof chart_type];


export var test_data = [
  { month: "January", desktop: 186, mobile: 80 },
  { month: "February", desktop: 305, mobile: 200 },
  { month: "March", desktop: 237, mobile: 120 },
  { month: "April", desktop: 73, mobile: 190 },
  { month: "May", desktop: 209, mobile: 130 },
  { month: "June", desktop: 214, mobile: 140 },
]


interface ChartOverlayProps {
  type: chart_type;
}





// 3. Component definition with explicit return
export function Chart_Overlay({ type }: ChartOverlayProps) {
const chartConfig = {
  desktop: {
    label: "Desktop",
    color: "#2563eb",
  },
  mobile: {
    label: "Mobile",
    color: "#60a5fa",
  },
} satisfies ChartConfig



  return (
   <Card>
    <ChartContainer config={chartConfig} className="h-[200px] w-full">
    <BarChart accessibilityLayer data={test_data}>
    <CartesianGrid vertical={false} />
     <XAxis
      dataKey="month"
      tickLine={false}
      tickMargin={10}
      axisLine={false}
      tickFormatter={(value) => value.slice(0, 3)}
    />
    <ChartTooltip content={<ChartTooltipContent />} />
    <Bar dataKey="desktop" fill="var(--color-desktop)" radius={4} />
    <Bar dataKey="mobile" fill="var(--color-mobile)" radius={4} />
     </BarChart>
    </ChartContainer>
   </Card>
  );
}

