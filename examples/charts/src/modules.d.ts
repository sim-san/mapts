// The basic Plotly bundle (scatter, bar, pie) ships no types; the example and `@mapts/plotly` need only these.
declare module "plotly.js-basic-dist-min" {
  import type { GraphDiv } from "@mapts/plotly";
  const Plotly: {
    newPlot(el: HTMLElement, data: object[], layout?: object, config?: object): Promise<GraphDiv & HTMLElement>;
    react(el: GraphDiv, data: object[], layout?: object, config?: object): Promise<GraphDiv & HTMLElement>;
  };
  export default Plotly;
}
