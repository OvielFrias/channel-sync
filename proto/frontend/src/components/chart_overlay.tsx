import { Card } from "../../@/components/ui/card";
import { ChartContainer, type ChartConfig, ChartTooltip, ChartTooltipContent } from "../../@/components/ui/chart";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
export const chart_type = {
  Bar: 0,
  pie: 1
} as const;

export type chart_type = typeof chart_type[keyof typeof chart_type];


export var test_data = [
  { month: "January", shopify: 450, meta_ads: 180, google_ads: 220 },
  { month: "February", shopify: 620, meta_ads: 250, google_ads: 290 },
  { month: "March", shopify: 510, meta_ads: 210, google_ads: 240 },
  { month: "April", shopify: 390, meta_ads: 160, google_ads: 190 },
  { month: "May", shopify: 580, meta_ads: 230, google_ads: 270 },
  { month: "June", shopify: 640, meta_ads: 280, google_ads: 310 },
]

interface ChartOverlayProps {
  type: chart_type;
  data: any;
  config: ChartConfig
}


export const testchartConfig = {
  shopify: {
    label: "shopify",
    color: "#2563eb",
  },
  meta_ads: {
    label: "meta_ads",
    color: "#60a5fa",
  },
  google_ads: {
    label: "google_ads",
    color: "#2a4361",
  }
} satisfies ChartConfig
// 3. Component definition with explicit return
export function Chart_Overlay({ type , data, config  }: ChartOverlayProps ) {
const chartConfig = config satisfies ChartConfig

switch (type) {
  case 0:
    // Code executed when expression === value1
    break;
  case 1:
    // Code executed when expression === value2
    break;
  default:
    // Code executed if no cases match
}
  return (
   <Card>
    <ChartContainer config={chartConfig} className="h-[200px] w-full">
    <BarChart accessibilityLayer data={data}>
    <CartesianGrid vertical={false} />
     <XAxis
      dataKey="month"
      tickLine={false}
      tickMargin={10}
      axisLine={false}
      tickFormatter={(value) => value.slice(0, 3)}
    />
    <ChartTooltip content={<ChartTooltipContent />} />

    <Bar dataKey="shopify" fill="var(--color-shopify)" radius={2} />
    <Bar dataKey="meta_ads" fill="var(--color-meta)" radius={2} />
    <Bar dataKey="google_ads" fill="var(--color-google)" radius={2} />
     </BarChart>
    </ChartContainer>
   </Card>  
  );
}







