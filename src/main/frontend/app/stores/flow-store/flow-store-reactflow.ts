import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Node,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type OnConnect,
  type OnReconnect,
} from '@xyflow/react'
import type { StateCreator } from 'zustand/vanilla'
import type { ComponentNode, ComponentNodeData } from '~/routes/studio/canvas-flow/nodetypes/component-node'
import type { GroupNode } from '~/routes/studio/canvas-flow/nodetypes/group-node'
import { isStickyNote, type StickyNote } from '~/routes/studio/canvas-flow/nodetypes/sticky-note'
import type { CanvasSliceState } from '~/stores/flow-store/flow-store-canvas'
import { getEdgeLabelFromHandle } from '~/utils/flow-utils'
import { createHistoryStep } from '~/utils/diff'

export type FlowNode = ComponentNode | StickyNote | GroupNode

export type ReactFlowHistoryState<NodeType extends Node = FlowNode, EdgeType extends Edge = Edge> = {
  nodes: NodeType[]
  edges: EdgeType[]
}

export type ReactFlowSliceState = {
  setEdges: (edges: Edge[]) => void
  setNodes: (nodes: FlowNode[]) => void
  updateNode: (
    nodeId: string,
    updates: Partial<FlowNode> | ((node: FlowNode) => Partial<FlowNode>),
    nodeType?: string,
    addHistory?: boolean,
  ) => void
  onEdgesChange: (changes: EdgeChange<Edge>[]) => void
  onNodesChange: (changes: NodeChange<FlowNode>[]) => void
  onConnect: OnConnect
  onReconnect: OnReconnect
  addChild: (parentId: string, child: ComponentNodeData) => void
  addHandle: (nodeId: string, handle: { type: string; index: number }) => void
  updateHandle: (nodeId: string, handleIndex: number, newHandle: { type: string; index: number }) => void
  createNodeId: (nodeType: string, parent?: FlowNode) => string
} & ReactFlowHistoryState

export const createReactFlowSlice: StateCreator<ReactFlowSliceState & CanvasSliceState, [], [], ReactFlowSliceState> = (
  set,
  get,
): ReactFlowSliceState => ({
  nodes: [],
  edges: [],
  setEdges(edges: Edge[]): void {
    set((state) => addEdgesHistoryStep(edges, state))
  },
  setNodes(nodes: FlowNode[]): void {
    set((state) => addNodesHistoryStep(nodes, state))
  },
  updateNode: (nodeId, updates, nodeType, addHistory?: boolean): void => {
    set((state) => {
      const updatedNodes = state.nodes.map((node) => {
        if (node.id !== nodeId || (nodeType && nodeType !== node.type)) return node
        const updatedNode: Node =
          typeof updates === 'function' ? { ...node, ...updates(node) } : { ...node, ...updates }
        return updatedNode as FlowNode
      })
      if (addHistory) return addNodesHistoryStep(updatedNodes, state)
      return { nodes: updatedNodes }
    })
  },
  onNodesChange: (changes): void => {
    const state = get()

    const movedNodeIds = new Set(
      changes.filter((nodeChange) => nodeChange.type === 'position').map((nodeChangePosition) => nodeChangePosition.id),
    )

    const updatedNodes = applyNodeChanges(changes, state.nodes)

    const nodes =
      movedNodeIds.size === 0
        ? updatedNodes
        : updatedNodes.map((node) => {
            if (!isStickyNote(node) || !node.data.attachedToNodeId) return node

            if (movedNodeIds.has(node.data.attachedToNodeId)) {
              const parent = updatedNodes.find((updatedNode) => updatedNode.id === node.data.attachedToNodeId)
              if (!parent) return node
              return {
                ...node,
                position: {
                  x: parent.position.x + (node.data.offsetX ?? 0),
                  y: parent.position.y + (node.data.offsetY ?? 0),
                },
              }
            }

            if (movedNodeIds.has(node.id)) {
              const parent = updatedNodes.find((updatedNode) => updatedNode.id === node.data.attachedToNodeId)
              if (!parent) return node
              return {
                ...node,
                data: {
                  ...node.data,
                  offsetX: node.position.x - parent.position.x,
                  offsetY: node.position.y - parent.position.y,
                },
              }
            }

            return node
          })

    set(() => ({ nodes }))
    // TODO update history
  },
  onEdgesChange: (changes): void => {
    // TODO why not type === 'add' as well?
    /* const structuralChange = changes.some((change) => change.type === 'remove')

       if (structuralChange) {
         saveToHistory()
       } */

    set((state) => ({ edges: applyEdgeChanges(changes, state.edges) }))
    // TODO update history
  },
  onConnect: (connection): void => {
    const { nodes, edges } = get()
    const sourceNode = nodes.find((node) => node.id === connection.source)
    const label = getEdgeLabelFromHandle(sourceNode, connection.sourceHandle)

    if (wouldCreateDuplicateForward(edges, connection.source, connection.target, label)) return

    set({ edges: addEdge({ ...connection, type: 'frankEdge', data: { label } }, edges) })
    // TODO update history
  },
  onReconnect: (oldEdge, newConnection): void => {
    const { nodes, edges } = get()
    const sourceNode = nodes.find((node) => node.id === newConnection.source)
    const label = getEdgeLabelFromHandle(sourceNode, newConnection.sourceHandle)

    const edgesWithoutOld = edges.filter((edge) => edge.id !== oldEdge.id)
    if (wouldCreateDuplicateForward(edgesWithoutOld, newConnection.source, newConnection.target, label)) return

    set({
      edges: [...edgesWithoutOld, { ...newConnection, id: oldEdge.id, type: 'frankEdge', data: { label } }],
    })
    // TODO update history
  },
  addChild: (parentId, child): void => {
    const { updateNode } = get()

    updateNode(
      parentId,
      (parentNode) => {
        if (parentNode.type === 'sticky-note') return parentNode
        const updatedParentNode = { ...parentNode }

        let updatedData: FlowNode['data'] | null = null
        if (parentNode.type === 'group-node')
          updatedData = {
            ...parentNode.data,
            childrenNames: [...(parentNode.data.childrenNames ?? []), child.name],
          }
        else if (parentNode.type === 'component') {
          updatedData = {
            ...parentNode.data,
            children: [...(parentNode.data.children ?? []), child],
          }
        }

        if (updatedData) updatedParentNode.data = updatedData
        return updatedParentNode
      },
      'component',
      false,
    )
  },
  addHandle: (_nodeId, _handle): void => {
    /* To be implemented */
  },
  updateHandle: (_nodeId, _handleIndex, _newHandle): void => {
    /* To be implemented */
  },
  createNodeId: (nodeType: string, parent?: FlowNode): string => {
    const counter = ++get().nodes.length
    // radix of 16 for hexadecimal, padding with 'a' to ensure a 4 length id string
    const uuid = counter.toString(16).padStart(4, 'a')
    const parentPrefix = parent ? `${parent.id}-` : ''
    return `${parentPrefix}${nodeType}${uuid}`
  },
})

function addNodesHistoryStep(
  updatedNodes: FlowNode[],
  state: ReactFlowSliceState & CanvasSliceState,
): Partial<ReactFlowSliceState & CanvasSliceState> {
  const { nodes, edges, addHistory } = state
  addHistory(createHistoryStep({ nodes: updatedNodes, edges }, { nodes, edges }))
  return { nodes: updatedNodes }
}

function addEdgesHistoryStep(
  updatedEdges: Edge[],
  state: ReactFlowSliceState & CanvasSliceState,
): Partial<ReactFlowSliceState & CanvasSliceState> {
  const { nodes, edges, addHistory } = state
  addHistory(createHistoryStep({ nodes, edges: updatedEdges }, { nodes, edges }))
  return { edges: updatedEdges }
}

function wouldCreateDuplicateForward(edges: Edge[], source: string, target: string, label: string): boolean {
  // TODO create edge type so that data isn't unknown
  return edges.some((edge) => edge.source === source && edge.target === target && edge.data?.label === label)
}
