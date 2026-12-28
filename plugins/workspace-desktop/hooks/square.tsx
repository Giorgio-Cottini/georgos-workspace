import type { ClientModule } from 'claude-code'

// One square of the control centre beside the prompt: the glyph of its entry on 3 by 1
// cells. A left click posts the press to controlcentre.tsx. The cell holds no hover, so the
// square fills itself while the pointer is over it.
type SquareProps = { glyph: string; color: string; fill: string; isLit: boolean }
type SquareState = { isHovered: boolean }

const Square: ClientModule<SquareProps, SquareState> = ({ glyph, color, fill, isLit }, surface) => {
  surface.onPointer(event => {
    if (event.type === 'enter') surface.setState({ isHovered: true })
    else if (event.type === 'leave') surface.setState({ isHovered: false })
    else if (event.type === 'up' && event.button === 'left') surface.post({ press: true })
  })
  const { Box, Text } = surface.elements
  const isFilled = isLit || surface.state?.isHovered === true
  return (
    <Box
      width={3}
      height={1}
      justifyContent="center"
      alignItems="center"
      backgroundColor={isFilled ? fill : undefined}
    >
      <Text color={color}>{glyph}</Text>
    </Box>
  )
}

export default Square
